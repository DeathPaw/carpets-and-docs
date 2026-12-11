package ru.carpet.service;

import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import ru.carpet.audit.AuditUser;
import ru.carpet.exception.BusinessRuleException;
import ru.carpet.model.PayScheme;
import ru.carpet.repository.PayrollRepository;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.LocalDate;
import java.time.YearMonth;
import java.util.*;

/**
 * Расчёт ФОТ (ТЗ v2, блоки 3 и 4).
 *
 * <p>Автоматика опирается на факты, которые система и так знает: завершённый
 * ковёр с площадью и бригадой, назначенные водителю точки, смены в табеле.
 * Каждое начисление — отдельная строка со ссылкой на источник, поэтому
 * повторный пересчёт обновляет строку, а не плодит дубли.
 *
 * <p>Ручные правки оператора переживают пересчёт: сумма остаётся его, а рядом
 * хранится пересчитанное автоматическое значение — расхождение видно в ведомости.
 */
@Service
public class PayrollService {

    private final PayrollRepository repository;
    private final AuditLogService auditLogService;
    /** ТЗ v2, блок 5: выездные чистки оплачиваются по тем же правилам. */
    private final ru.carpet.repository.OnsiteCleaningRepository onsiteRepository;

    public PayrollService(PayrollRepository repository, AuditLogService auditLogService,
                          ru.carpet.repository.OnsiteCleaningRepository onsiteRepository) {
        this.repository = repository;
        this.auditLogService = auditLogService;
        this.onsiteRepository = onsiteRepository;
    }

    private static final BigDecimal ZERO = BigDecimal.ZERO;
    private static final BigDecimal HUNDRED = BigDecimal.valueOf(100);

    /**
     * Округление начисления до 100 ₽ (ТЗ, блок 4): математическое, половина
     * вверх. Применяется один раз к месячному итогу сотрудника, промежуточные
     * суммы не округляются. 105 → 100, 125 → 100, 150 → 200, 151 → 200.
     */
    public static BigDecimal roundToHundred(BigDecimal value) {
        if (value == null) return ZERO;
        return value.divide(HUNDRED, 4, RoundingMode.HALF_UP)
                .add(new BigDecimal("0.5"))
                .setScale(0, RoundingMode.FLOOR)
                .multiply(HUNDRED);
    }

    // ------------------------------------------------------------------
    // Пересчёт месяца
    // ------------------------------------------------------------------

    @Transactional
    /**
     * ПР-026: начисления открытых месяцев периода пересчитываются сами перед
     * показом отчёта, ведомости или расчётного листа — чтобы ФОТ по уже
     * отмеченным сменам был виден сразу, без кнопки «Пересчитать». Закрытые
     * месяцы и будущие не трогаем; предупреждения (нет нормы дней) не мешают показу.
     */
    public void refreshOpenMonths(LocalDate from, LocalDate to) {
        YearMonth current = YearMonth.now();
        YearMonth start = from == null ? current : YearMonth.from(from);
        YearMonth end = to == null ? current : YearMonth.from(to);
        if (end.isAfter(current)) end = current;
        int guard = 0;
        for (YearMonth ym = start; !ym.isAfter(end) && guard < 36; ym = ym.plusMonths(1), guard++) {
            if (Boolean.TRUE.equals(repository.month(ym.toString()).get("closed"))) continue;
            try { recalculateMonth(ym.toString()); } catch (BusinessRuleException ignored) { /* закрыт параллельно */ }
        }
    }

    public Map<String, Object> recalculateMonth(String yearMonth) {
        var month = repository.month(yearMonth);
        if (Boolean.TRUE.equals(month.get("closed"))) {
            throw new BusinessRuleException("Ведомость за " + yearMonth + " закрыта — пересчёт запрещён.");
        }

        List<Long> aliveItemEntries = new ArrayList<>();
        int itemsProcessed = 0;

        // ---- сдельная работа и смены стирщиков ----
        for (var item : repository.completedItems(yearMonth)) {
            Long itemId = ((Number) item.get("id")).longValue();
            BigDecimal area = (BigDecimal) item.get("area");
            LocalDate completedOn = ((java.sql.Date) item.get("completed_on")).toLocalDate();
            List<Long> employeeIds = employeeIds(item.get("employee_ids"));
            if (employeeIds.isEmpty() || area == null) continue;
            itemsProcessed++;

            var shares = resolveShares(itemId, employeeIds, yearMonth);
            for (var share : shares.entrySet()) {
                Long employeeId = share.getKey();
                BigDecimal percent = share.getValue();
                PayScheme scheme = repository.schemeAt(employeeId, completedOn).orElse(null);
                if (scheme == null) continue;

                if ("SALARY".equals(scheme.scheme())) {
                    // Окладнику сдельного не начисляем, но день работы отмечаем сменой.
                    repository.ensureShift(employeeId, completedOn, "AUTO", "обработка ковра", "system");
                    continue;
                }
                if (!"PIECEWORK".equals(scheme.scheme())) continue;

                BigDecimal rate = scheme.ratePerSqm() == null ? ZERO : scheme.ratePerSqm();
                BigDecimal amount = area.multiply(rate)
                        .multiply(percent).divide(HUNDRED, 2, RoundingMode.HALF_UP);
                repository.upsertAutoEntry(employeeId, yearMonth, completedOn, "PIECEWORK",
                        "ITEM", itemId, amount,
                        String.format("%s: %s м² × %s ₽/м² × %s%%",
                                item.get("item_name"), plain(area), plain(rate), plain(percent)));
                aliveItemEntries.add(itemId);
            }
        }
        repository.deleteOrphanAutoEntries(yearMonth, "ITEM", aliveItemEntries);

        // ---- выездные чистки: те же сделка и смены ----
        List<Long> aliveOnsite = new ArrayList<>();
        for (var cleaning : onsiteRepository.completed(yearMonth)) {
            Long cleaningId = ((Number) cleaning.get("id")).longValue();
            BigDecimal area = (BigDecimal) cleaning.get("area");
            LocalDate completedOn = ((java.sql.Date) cleaning.get("completed_on")).toLocalDate();
            if (area == null) continue;

            var workers = onsiteRepository.workers(cleaningId);
            for (var w : workers) {
                Long employeeId = ((Number) w.get("employee_id")).longValue();
                BigDecimal percent = new BigDecimal(String.valueOf(w.get("percent")));
                PayScheme scheme = repository.schemeAt(employeeId, completedOn).orElse(null);
                if (scheme == null) continue;

                if ("SALARY".equals(scheme.scheme())) {
                    repository.ensureShift(employeeId, completedOn, "AUTO", "выездная чистка", "system");
                    continue;
                }
                if (!"PIECEWORK".equals(scheme.scheme())) continue;

                BigDecimal rate = scheme.ratePerSqm() == null ? ZERO : scheme.ratePerSqm();
                BigDecimal amount = area.multiply(rate)
                        .multiply(percent).divide(HUNDRED, 2, RoundingMode.HALF_UP);
                repository.upsertAutoEntry(employeeId, yearMonth, completedOn, "PIECEWORK",
                        "ONSITE", cleaningId, amount,
                        String.format("выезд к «%s»: %s м² × %s ₽/м² × %s%%",
                                cleaning.get("client_name"), plain(area), plain(rate), plain(percent)));
                aliveOnsite.add(cleaningId);
            }
        }
        repository.deleteOrphanAutoEntries(yearMonth, "ONSITE", aliveOnsite);

        // ---- водители: точки и смены ----
        Map<Long, Map<LocalDate, Integer>> pointsByEmployee = new LinkedHashMap<>();
        for (var p : repository.driverPoints(yearMonth, null)) {
            Long employeeId = ((Number) p.get("employee_id")).longValue();
            pointsByEmployee.computeIfAbsent(employeeId, k -> repository.pointsByDay(k, yearMonth));
        }
        List<Long> alivePointDays = new ArrayList<>();
        List<Long> aliveShiftDays = new ArrayList<>();
        for (var e : pointsByEmployee.entrySet()) {
            Long employeeId = e.getKey();
            for (var day : e.getValue().entrySet()) {
                LocalDate date = day.getKey();
                int points = day.getValue();
                PayScheme scheme = repository.schemeAt(employeeId, date).orElse(null);
                if (scheme == null) continue;
                long dayKey = dayKey(date);

                if ("DRIVER_POINTS".equals(scheme.scheme())) {
                    BigDecimal rate = scheme.pointRate() == null ? ZERO : scheme.pointRate();
                    BigDecimal amount = rate.multiply(BigDecimal.valueOf(points));
                    repository.upsertAutoEntry(employeeId, yearMonth, date, "POINTS",
                            "POINTS_DAY", dayKey, amount,
                            points + " точ. × " + plain(rate) + " ₽");
                    alivePointDays.add(dayKey);
                } else if ("DRIVER_SHIFT".equals(scheme.scheme())) {
                    // Выполненные точки формируют одну смену за день, сколько бы их ни было.
                    repository.ensureShift(employeeId, date, "AUTO", "точки водителя", "system");
                    BigDecimal fix = scheme.shiftFix() == null ? ZERO : scheme.shiftFix();
                    int included = scheme.pointsIncluded() == null ? 0 : scheme.pointsIncluded();
                    BigDecimal extraRate = scheme.extraPointRate() == null ? ZERO : scheme.extraPointRate();
                    int extraPoints = Math.max(0, points - included);
                    BigDecimal amount = fix.add(extraRate.multiply(BigDecimal.valueOf(extraPoints)));
                    repository.upsertAutoEntry(employeeId, yearMonth, date, "SHIFT",
                            "SHIFT_DAY", dayKey, amount,
                            points + " точ.: смена " + plain(fix) + " ₽"
                                    + (extraPoints > 0 ? " + " + extraPoints + " × " + plain(extraRate) + " ₽" : ""));
                    aliveShiftDays.add(dayKey);
                }
            }
        }
        repository.deleteOrphanAutoEntries(yearMonth, "POINTS_DAY", alivePointDays);
        // ПР-022: смены водителя, у которых не осталось выполненных точек (перенос,
        // отмена, раньше — плановые назначения), убираем. Ручные смены не трогаем.
        repository.deleteDriverShiftsWithoutPoints(yearMonth);
        repository.deleteOrphanAutoEntries(yearMonth, "SHIFT_DAY", aliveShiftDays);

        // ---- оклад ----
        Integer normDays = (Integer) month.get("norm_days");
        List<String> warnings = new ArrayList<>();
        List<Long> aliveSalaryMonths = new ArrayList<>();
        for (var emp : repository.employeesWithSchemes(yearMonth)) {
            Long employeeId = ((Number) emp.get("id")).longValue();
            LocalDate lastDay = YearMonth.parse(yearMonth).atEndOfMonth();
            PayScheme scheme = repository.schemeAt(employeeId, lastDay).orElse(null);
            if (scheme == null || !"SALARY".equals(scheme.scheme())) continue;

            int shifts = repository.countShifts(employeeId, yearMonth);
            if (normDays == null || normDays <= 0) {
                // Делить на ноль нельзя: показываем это как задачу оператору, а не как 0 ₽.
                warnings.add("Не задана норма рабочих дней — оклад «" + emp.get("name") + "» не рассчитан");
                continue;
            }
            BigDecimal salary = scheme.salary() == null ? ZERO : scheme.salary();
            BigDecimal amount = salary.divide(BigDecimal.valueOf(normDays), 4, RoundingMode.HALF_UP)
                    .multiply(BigDecimal.valueOf(shifts))
                    .setScale(2, RoundingMode.HALF_UP);
            long monthKey = Long.parseLong(yearMonth.replace("-", ""));
            repository.upsertAutoEntry(employeeId, yearMonth, lastDay, "SALARY",
                    "MONTH", monthKey, amount,
                    "оклад " + plain(salary) + " ₽ / " + normDays + " дн. × " + shifts + " смен");
            aliveSalaryMonths.add(monthKey);
        }
        repository.deleteOrphanAutoEntries(yearMonth, "MONTH", aliveSalaryMonths);

        auditLogService.log("PAYROLL", null, "UPDATE",
                "Пересчитана ведомость за " + yearMonth + ": ковров " + itemsProcessed);

        Map<String, Object> result = new LinkedHashMap<>();
        result.put("year_month", yearMonth);
        result.put("items", itemsProcessed);
        result.put("warnings", warnings);
        return result;
    }

    /**
     * Доли участников за ковёр. Ручные доли не трогаем; иначе применяем
     * правило месяца: поровну между фактическими участниками либо заданные
     * проценты — последние применимы, только если состав совпал и сумма 100%.
     */
    private Map<Long, BigDecimal> resolveShares(Long itemId, List<Long> employeeIds, String yearMonth) {
        if (repository.hasManualShares(itemId)) {
            Map<Long, BigDecimal> manual = new LinkedHashMap<>();
            for (var s : repository.itemShares(itemId)) {
                manual.put(((Number) s.get("employee_id")).longValue(),
                        new BigDecimal(String.valueOf(s.get("percent"))));
            }
            return manual;
        }

        var rule = repository.shareRule(yearMonth).orElse(null);
        String mode = rule == null ? "EQUAL" : String.valueOf(rule.get("mode"));
        Map<Long, BigDecimal> shares = new LinkedHashMap<>();

        if ("PERCENT".equals(mode)) {
            Long ruleId = ((Number) rule.get("id")).longValue();
            Map<Long, BigDecimal> configured = new LinkedHashMap<>();
            BigDecimal sum = ZERO;
            for (var m : repository.shareRuleMembers(ruleId)) {
                BigDecimal pct = new BigDecimal(String.valueOf(m.get("percent")));
                configured.put(((Number) m.get("employee_id")).longValue(), pct);
                sum = sum.add(pct);
            }
            boolean sameTeam = configured.keySet().containsAll(employeeIds)
                    && employeeIds.containsAll(configured.keySet());
            if (sameTeam && sum.compareTo(HUNDRED) == 0) {
                shares.putAll(configured);
            }
        }

        if (shares.isEmpty()) {
            // По умолчанию и при несовпавшем составе — поровну между фактическими участниками.
            // Пять знаков: на троих это 33.33333 %, и сдельная сумма за ковёр
            // 3 м² по 300 ₽/м² выходит ровно 300 ₽, как в приёмочном тесте ТЗ.
            BigDecimal each = HUNDRED.divide(BigDecimal.valueOf(employeeIds.size()), 5, RoundingMode.HALF_UP);
            BigDecimal distributed = ZERO;
            for (int i = 0; i < employeeIds.size(); i++) {
                BigDecimal pct = i == employeeIds.size() - 1 ? HUNDRED.subtract(distributed) : each;
                distributed = distributed.add(pct);
                shares.put(employeeIds.get(i), pct);
            }
            mode = "EQUAL";
        }

        List<Map<String, Object>> rows = new ArrayList<>();
        for (var s : shares.entrySet()) {
            rows.add(Map.of("employee_id", s.getKey(), "percent", s.getValue()));
        }
        repository.replaceItemShares(itemId, rows, mode, "AUTO");
        return shares;
    }

    /**
     * Приводит точки водителя в соответствие с заказом (ТЗ, блок 3).
     *
     * <p>Один забор или один отвоз — одна точка. Перенос дня, снятие даты и
     * смена водителя обновляют запись, а не создают вторую; у отменённого
     * заказа точек нет вовсе.
     */
    @Transactional
    public void syncOrderPoints(Long orderId) {
        var order = repository.orderLegs(orderId).orElse(null);
        if (order == null) return;

        Object driverRaw = order.get("assigned_driver_id");
        Long driverId = driverRaw == null ? null : ((Number) driverRaw).longValue();
        boolean cancelled = "CANCELLED".equals(String.valueOf(order.get("status")));

        // ПР-022: назначение на день — это план. Точка (а с ней смена водителя)
        // появляется только когда этап выполнен: забор — заказ ушёл дальше «К забору»
        // или водитель отметил забор; доставка — заказ доставлен.
        boolean pickupDone = Boolean.TRUE.equals(order.get("pickup_done"));
        boolean deliveryDone = Boolean.TRUE.equals(order.get("delivery_done"));
        syncLeg(orderId, "PICKUP", driverId, pickupDone ? date(order.get("actual_pickup_date")) : null, cancelled);
        syncLeg(orderId, "DELIVERY", driverId, deliveryDone ? date(order.get("actual_delivery_date")) : null, cancelled);
    }

    private void syncLeg(Long orderId, String leg, Long driverId, LocalDate date, boolean cancelled) {
        if (cancelled || driverId == null || date == null) {
            repository.deleteDriverPoint(orderId, leg);
            return;
        }
        repository.upsertDriverPoint(orderId, leg, driverId, date, AuditUser.current());
    }

    private static LocalDate date(Object v) {
        if (v == null) return null;
        if (v instanceof java.sql.Date d) return d.toLocalDate();
        if (v instanceof LocalDate d) return d;
        return LocalDate.parse(String.valueOf(v));
    }

    // ------------------------------------------------------------------
    // Ведомость
    // ------------------------------------------------------------------

    /** Строка месячной ведомости по сотруднику. */
    public record SheetRow(
            Long employeeId,
            String employeeName,
            String scheme,
            Integer normDays,
            int shifts,
            int points,
            BigDecimal meters,
            BigDecimal autoAmount,
            BigDecimal corrections,
            BigDecimal beforeRounding,
            BigDecimal rounded,
            BigDecimal roundingDiff
    ) {}

    public Map<String, Object> sheet(String yearMonth) {
        var month = repository.month(yearMonth);
        Integer normDays = (Integer) month.get("norm_days");
        var entries = repository.entries(yearMonth, null);

        Map<Long, List<Map<String, Object>>> byEmployee = new LinkedHashMap<>();
        for (var e : entries) {
            byEmployee.computeIfAbsent(((Number) e.get("employee_id")).longValue(), k -> new ArrayList<>()).add(e);
        }

        List<SheetRow> rows = new ArrayList<>();
        BigDecimal totalRounded = ZERO;
        BigDecimal totalDiff = ZERO;

        for (var emp : repository.employeesWithSchemes(yearMonth)) {
            Long employeeId = ((Number) emp.get("id")).longValue();
            var list = byEmployee.getOrDefault(employeeId, List.of());
            PayScheme scheme = repository.schemeAt(employeeId, YearMonth.parse(yearMonth).atEndOfMonth())
                    .orElse(null);

            BigDecimal auto = ZERO, total = ZERO;
            for (var e : list) {
                BigDecimal amount = new BigDecimal(String.valueOf(e.get("amount")));
                Object autoRaw = e.get("auto_amount");
                BigDecimal autoAmount = autoRaw == null ? ZERO : new BigDecimal(String.valueOf(autoRaw));
                auto = auto.add(autoAmount);
                total = total.add(amount);
            }
            BigDecimal rounded = roundToHundred(total);
            BigDecimal diff = rounded.subtract(total);
            totalRounded = totalRounded.add(rounded);
            totalDiff = totalDiff.add(diff);

            rows.add(new SheetRow(
                    employeeId,
                    String.valueOf(emp.get("name")),
                    scheme == null ? null : scheme.scheme(),
                    normDays,
                    repository.countShifts(employeeId, yearMonth),
                    repository.pointsByDay(employeeId, yearMonth).values().stream().mapToInt(Integer::intValue).sum(),
                    metersOf(list),
                    auto,
                    total.subtract(auto),
                    total,
                    rounded,
                    diff
            ));
        }

        Map<String, Object> result = new LinkedHashMap<>();
        result.put("year_month", yearMonth);
        result.put("norm_days", normDays);
        result.put("closed", month.getOrDefault("closed", false));
        result.put("rows", rows);
        result.put("total_payroll", totalRounded);
        result.put("rounding_diff", totalDiff);
        return result;
    }

    /**
     * ПР-019: расчётная ведомость одного сотрудника за произвольный период.
     *
     * <p>Собирается из тех же данных, что и общая ведомость: начисления, смены,
     * точки и схемы оплаты. Округление до 100 ₽ в системе действует на месячный
     * итог, поэтому период режется по месяцам: у каждого месяца своя сумма до
     * округления, разница и сумма к выплате. Для целого месяца цифры совпадают с
     * общей ведомостью.
     */
    public Map<String, Object> statement(Long employeeId, LocalDate from, LocalDate to) {
        if (from == null || to == null || to.isBefore(from)) {
            throw new ru.carpet.exception.BusinessRuleException("Неверный период ведомости.");
        }
        if (java.time.temporal.ChronoUnit.MONTHS.between(YearMonth.from(from), YearMonth.from(to)) > 24) {
            throw new ru.carpet.exception.BusinessRuleException("Период ведомости — не больше двух лет.");
        }
        List<Map<String, Object>> entries = new ArrayList<>();
        List<Map<String, Object>> shifts = new ArrayList<>();
        List<Map<String, Object>> points = new ArrayList<>();
        List<Map<String, Object>> months = new ArrayList<>();
        BigDecimal totalBefore = ZERO, totalRounded = ZERO;

        for (YearMonth ym = YearMonth.from(from); !ym.isAfter(YearMonth.from(to)); ym = ym.plusMonths(1)) {
            String key = ym.toString();
            BigDecimal monthTotal = ZERO;
            // ПР-027: оклад начисляется одной строкой на последний день месяца за все
            // смены месяца. В неполном периоде берём его долю по сменам периода —
            // иначе лист за 1–15 число был без оклада, а за 16–30 — с окладом за месяц.
            var monthShifts = repository.shifts(key, employeeId);
            long periodShifts = monthShifts.stream().filter(sh -> inPeriod(sh.get("shift_date"), from, to)).count();
            boolean wholeMonth = !from.isAfter(ym.atDay(1)) && !to.isBefore(ym.atEndOfMonth());
            for (var e : repository.entries(key, employeeId)) {
                BigDecimal amount = new BigDecimal(String.valueOf(e.get("amount")));
                if ("SALARY".equals(e.get("kind")) && "MONTH".equals(e.get("source_type")) && !wholeMonth) {
                    if (monthShifts.isEmpty() || periodShifts == 0) continue;
                    BigDecimal share = amount.multiply(BigDecimal.valueOf(periodShifts))
                            .divide(BigDecimal.valueOf(monthShifts.size()), 2, RoundingMode.HALF_UP);
                    Map<String, Object> part = new LinkedHashMap<>(e);
                    part.put("amount", share);
                    part.put("entry_date", to.isBefore(ym.atEndOfMonth()) ? to.toString() : ym.atEndOfMonth().toString());
                    part.put("details", e.get("details") + " — за период: " + periodShifts + " из " + monthShifts.size() + " смен");
                    entries.add(part);
                    monthTotal = monthTotal.add(share);
                    continue;
                }
                if (!inPeriod(e.get("entry_date"), from, to)) continue;
                entries.add(e);
                monthTotal = monthTotal.add(amount);
            }
            for (var sh : monthShifts) {
                if (inPeriod(sh.get("shift_date"), from, to)) shifts.add(sh);
            }
            for (var pt : repository.driverPoints(key, employeeId)) {
                if (inPeriod(pt.get("point_date"), from, to)) points.add(pt);
            }
            BigDecimal rounded = roundToHundred(monthTotal);
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("year_month", key);
            // Месяц попал в период не целиком — округление считается от его части.
            m.put("partial", from.isAfter(ym.atDay(1)) || to.isBefore(ym.atEndOfMonth()));
            m.put("total", monthTotal);
            m.put("rounded", rounded);
            m.put("rounding_diff", rounded.subtract(monthTotal));
            months.add(m);
            totalBefore = totalBefore.add(monthTotal);
            totalRounded = totalRounded.add(rounded);
        }

        // Итоги по видам начислений: сдельно, оклад, смены, точки, ручные.
        Map<String, BigDecimal> byKind = new LinkedHashMap<>();
        for (var e : entries) {
            byKind.merge(String.valueOf(e.get("kind")), new BigDecimal(String.valueOf(e.get("amount"))), BigDecimal::add);
        }
        List<PayScheme> schemes = repository.schemes(employeeId).stream()
                .filter(sc -> !sc.validFrom().isAfter(to) && (sc.validTo() == null || !sc.validTo().isBefore(from)))
                .toList();

        Map<String, Object> result = new LinkedHashMap<>();
        result.put("employee_id", employeeId);
        result.put("from", from.toString());
        result.put("to", to.toString());
        result.put("schemes", schemes);
        result.put("shifts", shifts);
        result.put("points", points);
        result.put("entries", entries);
        result.put("by_kind", byKind);
        result.put("meters", metersOf(entries));
        result.put("months", months);
        result.put("total_before_rounding", totalBefore);
        result.put("rounding_diff", totalRounded.subtract(totalBefore));
        result.put("total_payout", totalRounded);
        return result;
    }

    private static boolean inPeriod(Object date, LocalDate from, LocalDate to) {
        if (date == null) return false;
        LocalDate d = LocalDate.parse(String.valueOf(date).substring(0, 10));
        return !d.isBefore(from) && !d.isAfter(to);
    }

    /** Метры сотрудника за месяц — из деталей сдельных строк ведомости. */
    private BigDecimal metersOf(List<Map<String, Object>> entries) {
        BigDecimal meters = ZERO;
        for (var e : entries) {
            if (!"PIECEWORK".equals(e.get("kind"))) continue;
            String details = String.valueOf(e.get("details"));
            var matcher = java.util.regex.Pattern.compile("([0-9]+(?:[.,][0-9]+)?) м²").matcher(details);
            if (matcher.find()) meters = meters.add(new BigDecimal(matcher.group(1).replace(',', '.')));
        }
        return meters;
    }

    @Transactional
    public void closeMonth(String yearMonth, boolean closed) {
        repository.setClosed(yearMonth, closed, AuditUser.current());
        auditLogService.log("PAYROLL", null, closed ? "DEACTIVATE" : "ACTIVATE",
                "Ведомость за " + yearMonth + (closed ? " закрыта" : " открыта заново"));
    }

    private static List<Long> employeeIds(Object raw) {
        List<Long> ids = new ArrayList<>();
        if (raw instanceof java.sql.Array array) {
            try {
                Object[] values = (Object[]) array.getArray();
                for (Object v : values) if (v != null) ids.add(((Number) v).longValue());
            } catch (Exception ignored) { /* пустой массив — некому начислять */ }
        }
        return ids;
    }

    private static long dayKey(LocalDate date) {
        return Long.parseLong(date.toString().replace("-", ""));
    }

    private static String plain(BigDecimal v) {
        return v == null ? "0" : v.stripTrailingZeros().toPlainString();
    }
}
