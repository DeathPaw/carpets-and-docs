-- V67: точки и смены водителя — только за выполненные этапы (ПР-022).
--
-- Раньше точка появлялась при назначении заказа на день в логистике, и за
-- будущие развозки в табель попадали смены. Теперь точка есть только у
-- выполненного этапа: забор — заказ ушёл дальше «К забору» (или водитель
-- отметил забор), доставка — заказ доставлен. Убираем автоматически созданные
-- точки невыполненных этапов и автосмены водителей, оставшиеся без точек.
-- Ручные точки и смены не трогаем. Начисления пересчитаются кнопкой
-- «Пересчитать» в «Зарплате» (у закрытых месяцев — после открытия).

DELETE FROM driver_points p
 USING orders o
 WHERE p.order_id = o.id AND p.source = 'AUTO'
   AND (
        (p.leg = 'PICKUP' AND o.status IN ('LEAD', 'CREATED', 'FOR_PICKUP', 'CANCELLED')
           AND NOT EXISTS (SELECT 1 FROM order_items oi
                             JOIN order_item_services ois ON ois.order_item_id = oi.id
                             JOIN skus s ON s.id = ois.sku_id
                            WHERE oi.order_id = o.id AND ois.status = 'DONE'
                              AND s.triggers_order_status = 'IN_PROGRESS'))
     OR (p.leg = 'DELIVERY' AND o.status NOT IN ('DELIVERED', 'PARTIALLY_DELIVERED', 'COMPLETED'))
   );

DELETE FROM work_shifts w
 WHERE w.source = 'AUTO' AND w.reason = 'точки водителя'
   AND NOT EXISTS (SELECT 1 FROM driver_points p
                    WHERE p.employee_id = w.employee_id AND p.point_date = w.shift_date);
