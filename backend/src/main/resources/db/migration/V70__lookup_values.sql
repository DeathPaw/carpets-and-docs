-- V70: справочники каналов привлечения и поводов обращения (ПР-030).
--
-- Раньше списки жили в коде фронта, и новый канал требовал программиста.
-- Теперь это строки справочника: название правится, ненужные выключаются.
-- Код (code) — то, что хранится в clients.source и orders.order_reason; он не
-- меняется при переименовании, поэтому история заказов и аналитика остаются
-- верными. Выключенный вариант не предлагается в формах, но в старых заказах
-- и отчётах показывается своим названием.
CREATE TABLE IF NOT EXISTS lookup_values (
    id          BIGSERIAL PRIMARY KEY,
    kind        VARCHAR(30)  NOT NULL,
    code        VARCHAR(40)  NOT NULL,
    name        VARCHAR(200) NOT NULL,
    sort_order  INT          NOT NULL DEFAULT 0,
    is_active   BOOLEAN      NOT NULL DEFAULT TRUE,
    -- Для «Другой …»: оператор обязан дописать уточнение.
    requires_note BOOLEAN    NOT NULL DEFAULT FALSE,
    created_at  TIMESTAMP    NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMP    NOT NULL DEFAULT NOW(),
    UNIQUE (kind, code),
    CONSTRAINT lookup_values_kind_check CHECK (kind IN ('CLIENT_SOURCE', 'ORDER_REASON'))
);

INSERT INTO lookup_values (kind, code, name, sort_order, requires_note) VALUES
  ('CLIENT_SOURCE', 'REVIVAL_BASE',   'Историческая база «Возрождения»', 10, FALSE),
  ('CLIENT_SOURCE', 'RECOMMENDATION', 'Рекомендация', 20, FALSE),
  ('CLIENT_SOURCE', 'OLD_SITE',       'Старый сайт himchist.spb.ru', 30, FALSE),
  ('CLIENT_SOURCE', 'KOVROKOT_SITE',  'Сайт «Коврокот»', 40, FALSE),
  ('CLIENT_SOURCE', 'YANDEX_DIRECT',  'Яндекс.Директ', 50, FALSE),
  ('CLIENT_SOURCE', 'YANDEX_SEARCH',  'Поиск Яндекса', 60, FALSE),
  ('CLIENT_SOURCE', 'YANDEX_MAPS',    'Яндекс Карты', 70, FALSE),
  ('CLIENT_SOURCE', 'OTHER',          'Другой источник', 900, TRUE),
  ('CLIENT_SOURCE', 'UNKNOWN',        'Неизвестно', 990, FALSE),
  ('ORDER_REASON',  'SEASONAL',   'Плановая сезонная чистка', 10, FALSE),
  ('ORDER_REASON',  'PET',        'Моча или запах от животного', 20, FALSE),
  ('ORDER_REASON',  'STAIN',      'Пятно или локальное загрязнение', 30, FALSE),
  ('ORDER_REASON',  'WET',        'Мокрый или залитый ковёр', 40, FALSE),
  ('ORDER_REASON',  'GENERAL',    'Общее загрязнение', 50, FALSE),
  ('ORDER_REASON',  'RENOVATION', 'После ремонта или переезда', 60, FALSE),
  ('ORDER_REASON',  'EVENT',      'Подготовка к событию', 70, FALSE),
  ('ORDER_REASON',  'OTHER',      'Другой повод', 900, TRUE),
  ('ORDER_REASON',  'NOT_TOLD',   'Клиент не сообщил', 990, FALSE)
ON CONFLICT (kind, code) DO NOTHING;
