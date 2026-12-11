package ru.carpet.service;

import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Service;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.LocalDate;
import java.time.YearMonth;
import java.time.temporal.ChronoUnit;
import java.util.*;

/**
 * Финансовые сводки по месяцам (ПР-034, ПР-035) и регулярные расходы (ПР-036).
 *
 * <p>Методика (согласована с заказчиком), это финансовый результат, а не
 * бухгалтерская прибыль:
 * <ul>
 *   <li>оборот месяца — оплаченные заказы по дате оплаты минус возвраты и
 *       компенсации клиентам по дате возврата;</li>
 *   <li>расходы месяца — затраты из «Расходов» (записи затрат и полученные
 *       закупки, с распределением периода по дням), помесячные статьи и ФОТ
 *       (начисления месяца ведомости).</li>
 * </ul>
 * Статья «Расходные материалы» в помесячных суммах — зеркало полученных закупок
 * (их пишет раздел «Закупки»); закупки уже входят в затраты, поэтому статью не
 * суммируем — иначе они посчитались бы дважды.
 */
@Service
public class FinanceService {

    private static final String SUPPLY_MIRROR_CATEGORY = "Расходные материалы";
    private static final String PAYROLL_CATEGORY = "ФОТ (зарплата)";
    private static final BigDecimal ZERO = BigDecimal.ZERO;

    private final NamedParameterJdbcTemplate jdbc;

    public FinanceService(NamedParameterJdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /**
     * ПР-036: постоянные статьи — в месяц автоматически, если месяц уже наступил и
     * попадает в срок действия статьи. Существующие строки не трогаем.
     */
    public void ensureRecurring(YearMonth ym) {
        if (ym.isAfter(YearMonth.now())) return;
        jdbc.update("""
            INSERT INTO monthly_expenses (category_id, year_month, amount, comment, is_auto)
            SELECT ec.id, :ym, ec.default_amount, 'регулярный расход', TRUE
              FROM expense_categories ec
             WHERE ec.is_fixed AND ec.default_amount IS NOT NULL AND ec.default_amount > 0
               AND (ec.fixed_from IS NULL OR ec.fixed_from <= :monthEnd)
               AND (ec.fixed_until IS NULL OR ec.fixed_until >= :monthStart)
            ON CONFLICT (category_id, year_month) DO NOTHING
        """, new MapSqlParameterSource()
                .addValue("ym", ym.toString())
                .addValue("monthStart", ym.atDay(1))
                .addValue("monthEnd", ym.atEndOfMonth()));
    }

    /** ПР-034: оборот, расходы и результат по месяцам периода. */
    public Map<String, Object> monthlySummary(YearMonth from, YearMonth to) {
        List<YearMonth> months = months(from, to);
        months.forEach(this::ensureRecurring);
        Map<String, BigDecimal> revenue = byMonth("""
            SELECT to_char(paid_on, 'YYYY-MM') AS ym, SUM(total_amount) AS v
              FROM (
                -- У старых оплаченных заказов даты оплаты нет — берём дату доставки,
                -- а если и её нет, последнее изменение заказа.
                SELECT total_amount, COALESCE(payment_date, actual_delivery_date, updated_at) AS paid_on
                  FROM orders WHERE paid
              ) p
             WHERE paid_on >= :from AND paid_on < :toNext GROUP BY 1
        """, from, to);
        Map<String, BigDecimal> refunds = byMonth("""
            SELECT to_char(occurred_on, 'YYYY-MM') AS ym, SUM(amount) AS v
              FROM order_refunds WHERE occurred_on >= :from AND occurred_on < :toNext GROUP BY 1
        """, from, to);
        Map<String, Map<String, BigDecimal>> cats = categoryAmounts(from, to);

        List<Map<String, Object>> rows = new ArrayList<>();
        BigDecimal sumRevenue = ZERO, sumExpenses = ZERO;
        for (YearMonth ym : months) {
            String key = ym.toString();
            BigDecimal rev = revenue.getOrDefault(key, ZERO).subtract(refunds.getOrDefault(key, ZERO));
            BigDecimal payroll = ZERO, other = ZERO;
            for (var e : cats.entrySet()) {
                BigDecimal v = e.getValue().getOrDefault(key, ZERO);
                if (PAYROLL_CATEGORY.equals(e.getKey())) payroll = payroll.add(v); else other = other.add(v);
            }
            BigDecimal expenses = payroll.add(other);
            Map<String, Object> row = new LinkedHashMap<>();
            row.put("month", key);
            row.put("revenue", rev);
            row.put("refunds", refunds.getOrDefault(key, ZERO));
            row.put("payroll", payroll);
            row.put("other_expenses", other);
            row.put("expenses", expenses);
            row.put("result", rev.subtract(expenses));
            rows.add(row);
            sumRevenue = sumRevenue.add(rev);
            sumExpenses = sumExpenses.add(expenses);
        }
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("months", rows);
        result.put("total_revenue", sumRevenue);
        result.put("total_expenses", sumExpenses);
        result.put("total_result", sumRevenue.subtract(sumExpenses));
        return result;
    }

    /** ПР-035: расходы по статьям за период — сумма, доля и помесячно. */
    public Map<String, Object> byCategory(YearMonth from, YearMonth to) {
        List<YearMonth> months = months(from, to);
        months.forEach(this::ensureRecurring);
        Map<String, Map<String, BigDecimal>> cats = categoryAmounts(from, to);
        BigDecimal total = cats.values().stream()
                .flatMap(m -> m.values().stream()).reduce(ZERO, BigDecimal::add);
        List<Map<String, Object>> rows = new ArrayList<>();
        for (var e : cats.entrySet()) {
            BigDecimal sum = e.getValue().values().stream().reduce(ZERO, BigDecimal::add);
            if (sum.signum() == 0) continue;
            Map<String, Object> row = new LinkedHashMap<>();
            row.put("category", e.getKey());
            row.put("amount", sum);
            row.put("percent", total.signum() == 0 ? ZERO
                    : sum.multiply(BigDecimal.valueOf(100)).divide(total, 1, RoundingMode.HALF_UP));
            Map<String, BigDecimal> perMonth = new LinkedHashMap<>();
            for (YearMonth ym : months) perMonth.put(ym.toString(), e.getValue().getOrDefault(ym.toString(), ZERO));
            row.put("by_month", perMonth);
            rows.add(row);
        }
        rows.sort((a, b) -> ((BigDecimal) b.get("amount")).compareTo((BigDecimal) a.get("amount")));
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("months", months.stream().map(YearMonth::toString).toList());
        result.put("categories", rows);
        result.put("total", total);
        return result;
    }

    /**
     * Расходы по статьям и месяцам: помесячные статьи (без зеркала закупок),
     * записи затрат и полученные закупки (cost_entries_all; период — по дням),
     * ФОТ отдельной статьёй.
     */
    private Map<String, Map<String, BigDecimal>> categoryAmounts(YearMonth from, YearMonth to) {
        Map<String, Map<String, BigDecimal>> out = new TreeMap<>();
        var params = new MapSqlParameterSource()
                .addValue("fromYm", from.toString()).addValue("toYm", to.toString())
                .addValue("from", from.atDay(1)).addValue("to", to.atEndOfMonth())
                .addValue("mirror", SUPPLY_MIRROR_CATEGORY);

        for (var r : jdbc.queryForList("""
            SELECT ec.name AS category, me.year_month AS ym, me.amount AS v
              FROM monthly_expenses me JOIN expense_categories ec ON ec.id = me.category_id
             WHERE me.year_month BETWEEN :fromYm AND :toYm AND ec.name <> :mirror
        """, params)) {
            add(out, (String) r.get("category"), (String) r.get("ym"), (BigDecimal) r.get("v"));
        }

        for (var r : jdbc.queryForList("""
            SELECT COALESCE(ec.name, 'Без статьи') AS category, c.allocation, c.amount,
                   c.entry_date, c.alloc_month, c.alloc_from, c.alloc_to
              FROM cost_entries_all c LEFT JOIN expense_categories ec ON ec.id = c.category_id
             WHERE (c.allocation = 'MONTH' AND c.alloc_month BETWEEN :from AND :to)
                OR (c.allocation = 'ORDER' AND c.entry_date BETWEEN :from AND :to)
                OR (c.allocation = 'PERIOD' AND c.alloc_from <= :to AND c.alloc_to >= :from)
        """, params)) {
            String cat = (String) r.get("category");
            BigDecimal amount = (BigDecimal) r.get("amount");
            switch (String.valueOf(r.get("allocation"))) {
                case "MONTH" -> add(out, cat, YearMonth.from(date(r.get("alloc_month"))).toString(), amount);
                case "ORDER" -> add(out, cat, YearMonth.from(date(r.get("entry_date"))).toString(), amount);
                case "PERIOD" -> {
                    // Как в себестоимости: сумма периода делится по календарным дням.
                    LocalDate pFrom = date(r.get("alloc_from")), pTo = date(r.get("alloc_to"));
                    long days = ChronoUnit.DAYS.between(pFrom, pTo) + 1;
                    for (YearMonth ym : months(YearMonth.from(pFrom), YearMonth.from(pTo))) {
                        if (ym.isBefore(from) || ym.isAfter(to)) continue;
                        LocalDate s = pFrom.isAfter(ym.atDay(1)) ? pFrom : ym.atDay(1);
                        LocalDate e = pTo.isBefore(ym.atEndOfMonth()) ? pTo : ym.atEndOfMonth();
                        long inMonth = ChronoUnit.DAYS.between(s, e) + 1;
                        add(out, cat, ym.toString(), amount.multiply(BigDecimal.valueOf(inMonth))
                                .divide(BigDecimal.valueOf(days), 2, RoundingMode.HALF_UP));
                    }
                }
                default -> { }
            }
        }

        for (var r : jdbc.queryForList("""
            SELECT year_month AS ym, SUM(amount) AS v FROM payroll_entries
             WHERE year_month BETWEEN :fromYm AND :toYm GROUP BY year_month
        """, params)) {
            add(out, PAYROLL_CATEGORY, (String) r.get("ym"), (BigDecimal) r.get("v"));
        }
        return out;
    }

    private Map<String, BigDecimal> byMonth(String sql, YearMonth from, YearMonth to) {
        Map<String, BigDecimal> m = new HashMap<>();
        for (var r : jdbc.queryForList(sql, new MapSqlParameterSource()
                .addValue("from", from.atDay(1)).addValue("toNext", to.plusMonths(1).atDay(1)))) {
            m.put((String) r.get("ym"), (BigDecimal) r.get("v"));
        }
        return m;
    }

    private static void add(Map<String, Map<String, BigDecimal>> out, String cat, String ym, BigDecimal v) {
        if (v == null) return;
        out.computeIfAbsent(cat, k -> new HashMap<>()).merge(ym, v, BigDecimal::add);
    }

    private static List<YearMonth> months(YearMonth from, YearMonth to) {
        List<YearMonth> list = new ArrayList<>();
        for (YearMonth ym = from; !ym.isAfter(to) && list.size() < 60; ym = ym.plusMonths(1)) list.add(ym);
        return list;
    }

    private static LocalDate date(Object v) {
        if (v instanceof java.sql.Date d) return d.toLocalDate();
        if (v instanceof LocalDate d) return d;
        return LocalDate.parse(String.valueOf(v).substring(0, 10));
    }
}
