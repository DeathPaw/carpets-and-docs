package ru.carpet.config;

import org.springframework.boot.jackson.JacksonComponent;
import tools.jackson.core.JsonGenerator;
import tools.jackson.databind.SerializationContext;
import tools.jackson.databind.ValueSerializer;

/**
 * ПР-023: календарная дата из БД (DATE → java.sql.Date) уходит в JSON как
 * «2026-10-04», без времени и часового пояса.
 *
 * <p>Jackson 3 по умолчанию писал java.sql.Date как момент времени в UTC:
 * полночь 04.10 по Москве превращалась в «2026-10-03T21:00:00Z», и фронт,
 * беря первые 10 символов, показывал предыдущий день. Так смещались даты в
 * табеле (клик по 04.10 — смена на 03.10), в начислениях, точках водителей и
 * отчётах на выборках через queryForList. В базе даты при этом верные.
 */
@JacksonComponent
public class SqlDateJsonSerializer extends ValueSerializer<java.sql.Date> {

    @Override
    public void serialize(java.sql.Date value, JsonGenerator gen, SerializationContext ctxt) {
        // toLocalDate() — в часовом поясе JVM, тот же, в котором JDBC прочитал DATE.
        gen.writeString(value.toLocalDate().toString());
    }

    @Override
    public Class<java.sql.Date> handledType() {
        return java.sql.Date.class;
    }
}
