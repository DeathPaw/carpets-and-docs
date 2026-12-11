package ru.carpet.controller;

import jakarta.validation.Valid;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.web.bind.annotation.*;
import ru.carpet.dto.*;
import ru.carpet.model.*;
import ru.carpet.repository.OrderItemPhotoRepository;
import ru.carpet.service.OrderItemService;
import ru.carpet.service.OrderItemServiceInstanceService;
import ru.carpet.service.OrderService;

import java.util.HashMap;
import java.util.List;
import java.util.Map;

@RestController
@RequestMapping("/api/orders")
public class OrderController {

    private final OrderService service;
    private final OrderItemService orderItemService;
    private final OrderItemServiceInstanceService serviceInstanceService;
    private final OrderItemPhotoRepository photoRepository;
    private final NamedParameterJdbcTemplate jdbc;
    private final ru.carpet.service.AuditLogService auditLogService;
    private final ru.carpet.repository.OrderItemAdjustmentRepository adjustmentRepository;
    private final ru.carpet.repository.OrderRefundRepository refundRepository;
    /** ТЗ v2: точки водителя пересобираются при смене водителя. */
    private final ru.carpet.service.PayrollService payrollService;

    public OrderController(OrderService service, OrderItemService orderItemService,
                           OrderItemServiceInstanceService serviceInstanceService,
                           OrderItemPhotoRepository photoRepository,
                           NamedParameterJdbcTemplate jdbc,
                           ru.carpet.service.AuditLogService auditLogService,
                           ru.carpet.repository.OrderItemAdjustmentRepository adjustmentRepository,
                           ru.carpet.repository.OrderRefundRepository refundRepository,
                           ru.carpet.service.PayrollService payrollService) {
        this.adjustmentRepository = adjustmentRepository;
        this.refundRepository = refundRepository;
        this.payrollService = payrollService;
        this.service = service;
        this.orderItemService = orderItemService;
        this.serviceInstanceService = serviceInstanceService;
        this.photoRepository = photoRepository;
        this.jdbc = jdbc;
        this.auditLogService = auditLogService;
    }

    /**
     * V46 (правка №3 от 13.09): выгрузка заказов в Excel — плоские строки со
     * всеми маркетинговыми полями, скидками, надбавками и доставкой.
     *
     * <p>Фильтры те же, что у списка: оператор сначала отбирает заказы на
     * странице, потом выгружает ровно их. Параметры дублируются осознанно —
     * так видно, что выгрузка и список отбирают одинаково.
     */
    @GetMapping("/export")
    public List<Map<String, Object>> export(
            @RequestParam(required = false) OrderStatus status,
            @RequestParam(required = false) List<OrderStatus> statuses,
            @RequestParam(required = false) String dateFrom,
            @RequestParam(required = false) String dateTo,
            @RequestParam(required = false) String dateField,
            @RequestParam(required = false) Long legacyId,
            @RequestParam(required = false) Long orderId,
            @RequestParam(required = false) String paymentType,
            @RequestParam(required = false) String clientPhone,
            @RequestParam(required = false) String clientName,
            @RequestParam(required = false) Long clientId,
            @RequestParam(required = false) Boolean noCoords,
            @RequestParam(required = false) Boolean overdueActual,
            @RequestParam(required = false) Boolean badAddress,
            @RequestParam(required = false) Boolean stuck,
            @RequestParam(required = false) String search,
            @RequestParam(required = false) List<String> districts,
            @RequestParam(required = false) Boolean onlyWarranty,
            @RequestParam(required = false) Boolean adjustedByProduction,
            @RequestParam(defaultValue = "50000") int limit
    ) {
        List<OrderStatus> effectiveStatuses = (statuses != null && !statuses.isEmpty())
                ? statuses
                : (status != null ? List.of(status) : null);
        ru.carpet.repository.OrderQuery query = ru.carpet.repository.OrderQuery.builder()
                .statuses(effectiveStatuses).dateFrom(dateFrom).dateTo(dateTo).dateField(dateField)
                .legacyId(legacyId).orderId(orderId).paymentType(paymentType)
                .clientPhone(clientPhone).clientName(clientName).clientId(clientId)
                .noCoords(noCoords).overdueActual(overdueActual).badAddress(badAddress).stuck(stuck)
                .search(search).districts(districts)
                .onlyWarranty(onlyWarranty).adjustedByProduction(adjustedByProduction).build();
        return service.exportRows(query, Math.min(limit, 50000));
    }

    @GetMapping
    public PageResponse<Order> getAll(
            @RequestParam(required = false) OrderStatus status,
            @RequestParam(required = false) List<OrderStatus> statuses,
            @RequestParam(required = false) String dateFrom,
            @RequestParam(required = false) String dateTo,
            // По какому полю даты фильтровать: created_at | pickup_date | delivery_date
            // | actual_pickup_date | actual_delivery_date. По умолчанию — created_at.
            @RequestParam(required = false) String dateField,
            @RequestParam(required = false) Long legacyId,
            @RequestParam(required = false) Long orderId,
            @RequestParam(required = false) String paymentType,
            @RequestParam(required = false) String clientPhone,
            @RequestParam(required = false) String clientName,
            @RequestParam(required = false) Long clientId,
            @RequestParam(required = false) List<String> sortBy,
            @RequestParam(required = false) List<String> sortDir,
            // true = только заказы с адресом, но без координат (для перехода с дашборда «Без координат»)
            @RequestParam(required = false) Boolean noCoords,
            // true = просрочка по факт. дате (для виджета на главной)
            @RequestParam(required = false) Boolean overdueActual,
            // true = пора забирать/доставлять, но адрес пуст (виджет «Без адреса»)
            @RequestParam(required = false) Boolean badAddress,
            @RequestParam(required = false) Boolean stuck,
            // Единый поиск: имя / телефон / legacy ID / номер заказа.
            @RequestParam(required = false) String search,
            @RequestParam(required = false) List<String> districts,
            // V19: только гарантийные (клик из аналитики).
            @RequestParam(required = false) Boolean onlyWarranty,
            // V44: только заказы, где производство поправило размеры/материал.
            @RequestParam(required = false) Boolean adjustedByProduction,
            @RequestParam(defaultValue = "0") int page,
            @RequestParam(defaultValue = "20") int size
    ) {
        List<OrderStatus> effectiveStatuses = (statuses != null && !statuses.isEmpty())
                ? statuses
                : (status != null ? List.of(status) : null);

        ru.carpet.repository.OrderQuery query = ru.carpet.repository.OrderQuery.builder()
                .statuses(effectiveStatuses).dateFrom(dateFrom).dateTo(dateTo).dateField(dateField)
                .legacyId(legacyId).orderId(orderId).paymentType(paymentType)
                .clientPhone(clientPhone).clientName(clientName).clientId(clientId)
                .sortBy(sortBy).sortDir(sortDir)
                .noCoords(noCoords).overdueActual(overdueActual).badAddress(badAddress).stuck(stuck).search(search).districts(districts)
                .onlyWarranty(onlyWarranty).adjustedByProduction(adjustedByProduction).build();

        List<Order> content = service.findAll(query, page, size);
        long totalElements = service.countAll(query);
        return new PageResponse<>(content, totalElements, page, size);
    }

    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    public Order create(@Valid @RequestBody CreateOrderRequest request) {
        Order order = service.create(request.clientId(), request.clientName(), request.comment(),
                request.pickupAddress(), request.deliveryAddress(), request.legacyId(),
                request.createdAt());
        // V46: повод обращения спрашивают при оформлении — пишем сразу, если указан.
        if (request.orderReason() != null && !request.orderReason().isBlank()) {
            return service.setOrderReason(order.id(), request.orderReason(), request.orderReasonNote());
        }
        return order;
    }

    @GetMapping("/{id}")
    public Order getById(@PathVariable Long id) {
        return service.findById(id);
    }

    @PatchMapping("/{id}/status")
    public Order updateStatus(@PathVariable Long id, @Valid @RequestBody UpdateOrderStatusRequest request) {
        return service.updateStatus(id, request.status(), request.cancellationReason(),
                request.cancelReasonCode());
    }

    /**
     * V46 (правка №3 от 13.09): основной повод обращения по заказу.
     * body: {"order_reason": "PET", "order_reason_note": "..."}.
     */
    @PatchMapping("/{id}/reason")
    public Order setOrderReason(@PathVariable Long id, @RequestBody Map<String, String> body) {
        return service.setOrderReason(id, body.get("order_reason"), body.get("order_reason_note"));
    }

    /**
     * Откат статуса на шаг назад по истории. body: {"reason": "..."} (обязательна, ≥10 символов).
     * Нужен когда оператор промахнулся кнопкой — обычные переходы односторонние.
     */
    @PatchMapping("/{id}/status/rollback")
    public Order rollbackStatus(@PathVariable Long id, @RequestBody Map<String, String> body) {
        return service.rollbackStatus(id, body.get("reason"));
    }

    @PatchMapping("/{id}/comment")
    public Order updateComment(@PathVariable Long id, @RequestBody Map<String, String> body) {
        return service.updateComment(id, body.get("comment"));
    }

    /**
     * V30: предварительный тип оплаты. body: {"preliminary_payment_type": "CASH"} либо null для сброса.
     * Это намерение, а не факт оплаты — фактическая фиксируется через /pay.
     */
    @PatchMapping("/{id}/preliminary-payment")
    public Order setPreliminaryPayment(@PathVariable Long id, @RequestBody Map<String, String> body) {
        return service.setPreliminaryPaymentType(id, body.get("preliminary_payment_type"));
    }

    /** V17: пометить заказ проблемным. body: {"is_problem": true/false, "reason": "..."} */
    @PatchMapping("/{id}/problem")
    public Order setProblem(@PathVariable Long id, @RequestBody Map<String, Object> body) {
        Boolean flag = (Boolean) body.getOrDefault("is_problem", Boolean.FALSE);
        String reason = (String) body.get("reason");
        return service.setProblem(id, Boolean.TRUE.equals(flag), reason);
    }

    /**
     * V18: свап услуги на позиции (платная Доставка ↔ Самовывоз).
     * body: {"new_sku_id": N}
     */
    @PostMapping("/{orderId}/items/{itemId}/services/{serviceId}/swap")
    public ru.carpet.model.OrderItemServiceInstance swapService(
            @PathVariable Long orderId, @PathVariable Long itemId,
            @PathVariable Long serviceId, @RequestBody Map<String, Object> body) {
        Long newSkuId = ((Number) body.get("new_sku_id")).longValue();
        return service.swapDeliveryService(itemId, serviceId, newSkuId);
    }

    @PatchMapping("/{id}/details")
    public Order updateDetails(@PathVariable Long id, @RequestBody UpdateOrderDetailsRequest request) {
        return service.updateDetails(id, request.pickupAddress(), request.deliveryAddress(),
                request.pickupApartment(), request.deliveryApartment(), request.legacyId(),
                request.pickupDate(), request.pickupTimeSlot(), request.deliveryDate(), request.deliveryTimeSlot(),
                request.pickupDistrict(), request.deliveryDistrict(),
                request.pickupLat(), request.pickupLon(),
                request.deliveryLat(), request.deliveryLon());
    }

    @PatchMapping("/{id}/actual-dates")
    public Order updateActualDates(@PathVariable Long id, @RequestBody UpdateActualDatesRequest request) {
        return service.updateActualDates(id, request.actualPickupDate(), request.actualPickupTimeSlot(),
                request.actualDeliveryDate(), request.actualDeliveryTimeSlot());
    }

    /**
     * Назначить/снять водителя (Спринт D, фидбэк 11 мая). Используется на странице
     * «Логистика»: оператор смотрит на карточку заказа в дне, кликает по чипу
     * «Водитель» и выбирает из плиток сотрудников.
     *
     * <p>body: {@code {"employee_id": 12}} или {@code {"employee_id": null}} для снятия.
     */
    @PatchMapping("/{id}/driver")
    public Map<String, Object> setDriver(@PathVariable Long id, @RequestBody Map<String, Object> body) {
        Object raw = body.get("employee_id");
        Long employeeId = raw instanceof Number n ? n.longValue() : null;
        // MapSqlParameterSource — допускает null в значениях, в отличие от Map.of.
        jdbc.update("""
            UPDATE orders SET assigned_driver_id = :eid, updated_at = NOW()
             WHERE id = :id
            """, new MapSqlParameterSource().addValue("eid", employeeId).addValue("id", id));
        var rows = jdbc.queryForList("""
            SELECT o.assigned_driver_id, e.name AS driver_name
              FROM orders o
              LEFT JOIN employees e ON e.id = o.assigned_driver_id
             WHERE o.id = :id
            """, Map.of("id", id));
        Map<String, Object> result = new HashMap<>(rows.isEmpty() ? Map.of() : rows.get(0));
        result.put("ok", true);
        Object driverName = result.get("driver_name");
        auditLogService.log("ORDER", id, "LOGISTICS", "Логистика, заказ #" + String.format("%05d", id) + ": "
                + (employeeId == null ? "водитель снят" : "водитель → " + (driverName != null ? driverName : "#" + employeeId)));
        // ТЗ v2: точки водителя идут за назначением — смена водителя переносит
        // их на нового, снятие убирает.
        payrollService.syncOrderPoints(id);
        return result;
    }

    @PostMapping("/{id}/pay")
    public Order pay(@PathVariable Long id, @Valid @RequestBody PayOrderRequest request) {
        return service.pay(id, request.paymentType());
    }

    /**
     * V45: возвраты и компенсации по заказу (правка №3 от 19.09) —
     * финансовые потери по претензиям клиента.
     */
    @GetMapping("/{id}/refunds")
    public List<ru.carpet.model.OrderRefund> refunds(@PathVariable Long id) {
        return refundRepository.findByOrderId(id);
    }

    @PostMapping("/{id}/refunds")
    @ResponseStatus(HttpStatus.CREATED)
    public ru.carpet.model.OrderRefund addRefund(@PathVariable Long id,
                                                 @Valid @RequestBody CreateRefundRequest request) {
        return service.addRefund(id, request.kind(), request.amount(), request.reason(),
                request.comment(), request.occurredOn());
    }

    @DeleteMapping("/{id}/refunds/{refundId}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void deleteRefund(@PathVariable Long id, @PathVariable Long refundId) {
        service.deleteRefund(id, refundId);
    }

    /**
     * V44: корректировки ковров по заказу (правка №2 от 17.09) — что поправило
     * производство: размеры, тип/материал, и как от этого изменилась цена.
     */
    @GetMapping("/{id}/adjustments")
    public List<ru.carpet.model.OrderItemAdjustment> adjustments(@PathVariable Long id) {
        return adjustmentRepository.findByOrderId(id);
    }

    /**
     * V43: флажок подтверждения клиента по дню выезда (правка №1 от 17.09).
     * {@code confirmed=false} — вернуть в «Уточнить».
     */
    /** ПР-006: зоны доставки забора и отвоза (по координатам адресов). */
    @GetMapping("/{id}/delivery-zones")
    public Map<String, Object> deliveryZones(@PathVariable Long id) {
        return service.deliveryZones(id);
    }

    /** ПР-010: журнал звонков по заказу. */
    @GetMapping("/{id}/calls")
    public List<Map<String, Object>> calls(@PathVariable Long id) {
        return service.calls(id);
    }

    @PatchMapping("/{id}/client-confirmed")
    public Order setClientConfirmed(@PathVariable Long id, @RequestBody Map<String, Object> body) {
        // ПР-010: leg = PICKUP (по умолчанию, как раньше) или DELIVERY.
        Object leg = body.get("leg");
        return service.setClientConfirmed(id, leg == null ? "PICKUP" : leg.toString(), Boolean.TRUE.equals(body.get("confirmed")));
    }

    /**
     * V42: пересчитать заказ по сегодняшнему прайсу. Обычно заказ считается по
     * прайсу на дату оформления — это осознанный переход на новые цены.
     */
    @PostMapping("/{id}/reprice")
    public Order reprice(@PathVariable Long id) {
        return service.repriceToCurrent(id);
    }

    @PostMapping("/{id}/duplicate")
    @ResponseStatus(HttpStatus.CREATED)
    public Order duplicateOrder(@PathVariable Long id) {
        return service.duplicateOrder(id);
    }

    @PostMapping("/{orderId}/items/{itemId}/duplicate")
    @ResponseStatus(HttpStatus.CREATED)
    public OrderItem duplicateItem(@PathVariable Long orderId, @PathVariable Long itemId) {
        return service.duplicateItem(orderId, itemId);
    }

    @PostMapping("/{id}/warranty")
    @ResponseStatus(HttpStatus.CREATED)
    public Order createWarranty(@PathVariable Long id, @Valid @RequestBody ru.carpet.dto.CreateWarrantyRequest request) {
        return service.createWarranty(id, request.itemIds(), request.warrantyComment());
    }

    /**
     * ПР-017: перевести этот заказ в гарантийный по исходному.
     * body: {"parent_order_id": 456, "warranty_comment": "..."}.
     */
    @PostMapping("/{id}/warranty/convert")
    public Order convertToWarranty(@PathVariable Long id, @RequestBody Map<String, Object> body) {
        Object parent = body.get("parent_order_id");
        Long parentId = parent == null ? null : Long.valueOf(parent.toString());
        Object comment = body.get("warranty_comment");
        return service.convertToWarranty(id, parentId, comment == null ? null : comment.toString());
    }

    @GetMapping("/{id}/warranty")
    public List<Order> getWarrantyOrders(@PathVariable Long id) {
        return service.findWarrantyOrders(id);
    }

    @GetMapping("/{id}/history")
    public List<OrderStatusHistory> getHistory(@PathVariable Long id) {
        service.findById(id); // 404 если не найден
        return service.getHistory(id);
    }

    @PostMapping("/{orderId}/items")
    @ResponseStatus(HttpStatus.CREATED)
    public OrderItem addItem(@PathVariable Long orderId,
                             @Valid @RequestBody CreateOrderItemRequest request) {
        return orderItemService.addItem(orderId, request.itemTypeId(), request.description());
    }

    @GetMapping("/{orderId}/items")
    public List<OrderItem> getItems(@PathVariable Long orderId) {
        return orderItemService.findByOrderId(orderId);
    }

    /**
     * Все услуги по всем позициям заказа одним запросом — фронт раньше делал
     * N запросов GET /api/orders/{}/items/{}/services по одному на каждую позицию.
     */
    @GetMapping("/{orderId}/services")
    public List<OrderItemServiceWithAssignees> getAllServices(@PathVariable Long orderId) {
        return serviceInstanceService.findByOrderIdWithAssignees(orderId);
    }

    @PatchMapping("/{orderId}/items/{itemId}/status")
    public OrderItem updateItemStatus(@PathVariable Long orderId,
                                      @PathVariable Long itemId,
                                      @Valid @RequestBody UpdateOrderItemStatusRequest request) {
        return orderItemService.updateStatus(itemId, request.status(), request.cancellationReason());
    }

    @PatchMapping("/{orderId}/items/{itemId}/description")
    public OrderItem updateItemDescription(@PathVariable Long orderId,
                                           @PathVariable Long itemId,
                                           @RequestBody Map<String, String> body) {
        return orderItemService.updateDescription(itemId, body.get("description"), body.get("defects"));
    }

    // Эндпоинт PATCH /items/{itemId}/price удалён: цена позиции = сумма цен услуг,
    // вручную её не редактируем (иначе путались модель и UX). Ручная цена остаётся
    // только на уровне услуги — /services/{serviceId}/price.

    /** ПР-028: заказы для доски логистики с архивом выполненных этапов за [from, to]. */
    @GetMapping("/logistics")
    public List<Order> logistics(@RequestParam java.time.LocalDate from, @RequestParam java.time.LocalDate to) {
        return service.findForLogistics(from, to);
    }

    /** ПР-002: количество штук в позиции. body: {"quantity": 46}. */
    @PatchMapping("/{orderId}/items/{itemId}/quantity")
    public OrderItem setItemQuantity(@PathVariable Long orderId, @PathVariable Long itemId,
                                     @RequestBody Map<String, Object> body) {
        Object q = body.get("quantity");
        if (q == null) throw new ru.carpet.exception.BusinessRuleException("Укажите количество.");
        return service.setItemQuantity(orderId, itemId, Integer.parseInt(q.toString()));
    }

    /** ПР-002: объединить одинаковые позиции заказа в одну «×N». */
    @PostMapping("/{orderId}/items/group-identical")
    public Map<String, Object> groupIdenticalItems(@PathVariable Long orderId) {
        return Map.of("merged", service.groupIdenticalItems(orderId));
    }

    /** ПР-002: отделить одну штуку в отдельную позицию. */
    @PostMapping("/{orderId}/items/{itemId}/split")
    public OrderItem splitOneItem(@PathVariable Long orderId, @PathVariable Long itemId) {
        return service.splitOneItem(orderId, itemId);
    }

    @PatchMapping("/{orderId}/items/{itemId}/dimensions")
    public Map<String, Object> updateItemDimensions(@PathVariable Long orderId,
                                          @PathVariable Long itemId,
                                          @Valid @RequestBody UpdateOrderItemDimensionsRequest request) {
        OrderItem updated = orderItemService.updateDimensions(itemId, request.length(), request.width(), request.weight(),
                request.area(), request.runningMeters());
        var switches = orderItemService.getLastSwitches();
        return Map.of("item", updated, "sku_switches", switches);
    }

    @GetMapping("/{id}/modifiers")
    public List<OrderModifier> getModifiers(@PathVariable Long id) {
        return service.getModifiers(id);
    }

    @PostMapping("/{id}/modifiers")
    public Order addModifier(@PathVariable Long id, @RequestBody Map<String, Long> body) {
        return service.addModifier(id, body.get("modifier_id"));
    }

    /** ПР-018: применить промокод. body: {"code": "LETO25"}. */
    @PostMapping("/{id}/promo")
    public Order applyPromo(@PathVariable Long id, @RequestBody Map<String, String> body) {
        return service.applyPromoCode(id, body.get("code"));
    }

    @DeleteMapping("/{id}/modifiers/{modifierId}")
    public Order removeModifier(@PathVariable Long id, @PathVariable Long modifierId) {
        return service.removeModifier(id, modifierId);
    }

    @PostMapping("/{id}/modifiers/push-to-client")
    public void pushModifiersToClient(@PathVariable Long id) {
        service.pushModifiersToClient(id);
    }

    @GetMapping("/{orderId}/items/{itemId}/photos")
    public List<OrderItemPhoto> getPhotos(@PathVariable Long orderId, @PathVariable Long itemId) {
        return photoRepository.findByOrderItemId(itemId);
    }

    /**
     * Все фото по всем позициям заказа одним запросом — спасает от N+1 на странице заказа.
     * Раньше фронт делал по запросу на каждую позицию.
     */
    @GetMapping("/{orderId}/photos")
    public List<OrderItemPhoto> getAllPhotos(@PathVariable Long orderId) {
        List<OrderItem> items = orderItemService.findByOrderId(orderId);
        if (items.isEmpty()) return List.of();
        return photoRepository.findByOrderItemIds(items.stream().map(OrderItem::id).toList());
    }

    @PostMapping("/{orderId}/items/{itemId}/photos")
    @ResponseStatus(HttpStatus.CREATED)
    public OrderItemPhoto addPhoto(@PathVariable Long orderId, @PathVariable Long itemId,
                                   @RequestBody Map<String, String> body) {
        OrderItemPhoto photo = photoRepository.save(itemId, body.get("filename"), body.get("content_type"), body.get("data"));
        auditLogService.log("ORDER", orderId, "PHOTO",
                "Заказ #" + String.format("%05d", orderId) + ", позиция #" + itemId + ": добавлено фото");
        return photo;
    }

    @DeleteMapping("/{orderId}/items/{itemId}/photos/{photoId}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void deletePhoto(@PathVariable Long orderId, @PathVariable Long itemId, @PathVariable Long photoId) {
        photoRepository.delete(photoId);
        auditLogService.log("ORDER", orderId, "PHOTO",
                "Заказ #" + String.format("%05d", orderId) + ", позиция #" + itemId + ": удалено фото");
    }
}
