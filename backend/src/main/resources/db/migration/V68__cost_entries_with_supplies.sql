-- V68: полученные закупки — в «Материальных закупках» без второй записи (ПР-040).
--
-- Закупка в статусе «Получено» и так несёт фактические дату, количество и
-- сумму. Раньше она шла только в помесячную статью «Расходные материалы», а в
-- реестр затрат и себестоимость за метр — нет, и сотрудники заводили вторую,
-- ручную запись. Теперь реестр, себестоимость и отчёты читают одно
-- представление: записи затрат плюс полученные закупки. Источник у закупки
-- один — сама заявка: правка суммы или возврат заявки в работу сразу меняет
-- все разделы. Закупки в представлении — с отрицательным id (не пересекаются
-- с записями затрат) и source = 'SUPPLY'.
--
-- possible_duplicate_supply_id — у ручной записи «Материальной закупки», если
-- в том же месяце есть полученная закупка с той же суммой: вероятный дубль,
-- который раньше заводили вручную. Сами записи не удаляем — решает человек.
CREATE OR REPLACE VIEW cost_entries_all AS
SELECT c.id, c.kind, c.entry_date, c.category_id, c.title, c.quantity, c.unit, c.amount,
       c.counterparty, c.comment, c.allocation, c.alloc_month, c.alloc_from, c.alloc_to,
       c.alloc_order_id, c.created_by, c.created_at, c.updated_at,
       'ENTRY'::varchar(10) AS source,
       NULL::bigint AS supply_request_id,
       CASE WHEN c.kind = 'MATERIAL' THEN (
           SELECT s.id FROM supply_requests s
            WHERE s.status = 'RECEIVED' AND s.actual_amount = c.amount
              AND date_trunc('month', s.received_on) = date_trunc('month', c.entry_date)
            ORDER BY s.id LIMIT 1)
       END AS possible_duplicate_supply_id
  FROM cost_entries c
UNION ALL
SELECT -s.id, 'MATERIAL', s.received_on,
       (SELECT ec.id FROM expense_categories ec WHERE ec.name = 'Расходные материалы' ORDER BY ec.id LIMIT 1),
       s.title, COALESCE(s.actual_quantity, s.quantity), s.unit, s.actual_amount,
       NULL, s.comment, 'MONTH', date_trunc('month', s.received_on)::date, NULL, NULL,
       NULL, s.created_by_name, s.created_at, s.updated_at,
       'SUPPLY', s.id, NULL
  FROM supply_requests s
 WHERE s.status = 'RECEIVED' AND s.actual_amount IS NOT NULL AND s.received_on IS NOT NULL;
