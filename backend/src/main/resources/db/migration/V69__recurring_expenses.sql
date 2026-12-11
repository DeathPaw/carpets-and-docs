-- V69: регулярные ежемесячные расходы (ПР-036).
--
-- Статья с флажком «постоянная» (is_fixed) и суммой по умолчанию теперь сама
-- попадает в каждый месяц своего срока действия (fixed_from..fixed_until) —
-- строкой в monthly_expenses с is_auto = TRUE. Фактическую сумму месяца
-- (например, электроэнергию по счёту) правят в этом месяце как обычно: строка
-- перестаёт быть автоматической и больше не перезаписывается. Изменение суммы
-- по умолчанию действует на месяцы, которые ещё не созданы; приостановить —
-- снять флажок или поставить дату окончания. Повторно одна и та же месячная
-- запись не создаётся (UNIQUE по статье и месяцу).
ALTER TABLE expense_categories ADD COLUMN IF NOT EXISTS fixed_from  DATE;
ALTER TABLE expense_categories ADD COLUMN IF NOT EXISTS fixed_until DATE;
ALTER TABLE monthly_expenses   ADD COLUMN IF NOT EXISTS is_auto     BOOLEAN NOT NULL DEFAULT FALSE;
