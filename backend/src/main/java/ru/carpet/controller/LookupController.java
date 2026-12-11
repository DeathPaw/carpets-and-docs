package ru.carpet.controller;

import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.jdbc.support.GeneratedKeyHolder;
import org.springframework.web.bind.annotation.*;
import ru.carpet.exception.BusinessRuleException;
import ru.carpet.service.AuditLogService;

import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * ПР-030: справочники «Каналы привлечения» (CLIENT_SOURCE) и «Поводы обращения»
 * (ORDER_REASON). Читают все (фронт грузит списки при старте, ещё до входа),
 * меняют админы.
 * Код записи не меняется — по нему хранятся клиенты и заказы.
 */
@RestController
@RequestMapping("/api/lookups")
public class LookupController {

    private static final Set<String> KINDS = Set.of("CLIENT_SOURCE", "ORDER_REASON");

    private final NamedParameterJdbcTemplate jdbc;
    private final AuditLogService auditLogService;

    public LookupController(NamedParameterJdbcTemplate jdbc, AuditLogService auditLogService) {
        this.jdbc = jdbc;
        this.auditLogService = auditLogService;
    }

    /** Все значения, включая выключенные: старые заказы показывают их названия. */
    @GetMapping
    public List<Map<String, Object>> list() {
        return jdbc.queryForList(
                "SELECT id, kind, code, name, sort_order, is_active, requires_note FROM lookup_values ORDER BY kind, sort_order, name",
                Map.of());
    }

    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    public Map<String, Object> create(@RequestBody Map<String, Object> body) {
        String kind = String.valueOf(body.get("kind"));
        if (!KINDS.contains(kind)) throw new BusinessRuleException("Неизвестный справочник: " + kind);
        String name = name(body);
        var kh = new GeneratedKeyHolder();
        jdbc.update("""
            INSERT INTO lookup_values (kind, code, name, sort_order, requires_note)
            VALUES (:k, 'NEW_' || nextval('lookup_values_id_seq'), :n,
                    COALESCE((SELECT MAX(sort_order) FROM lookup_values WHERE kind = :k AND sort_order < 900), 0) + 10, :rn)
        """, new MapSqlParameterSource().addValue("k", kind).addValue("n", name)
                .addValue("rn", Boolean.TRUE.equals(body.get("requires_note"))), kh, new String[]{"id"});
        Long id = kh.getKey().longValue();
        // Код — от id: стабильный и уникальный, переименование его не трогает.
        jdbc.update("UPDATE lookup_values SET code = 'C' || id WHERE id = :id", Map.of("id", id));
        auditLogService.log("LOOKUP", id, "CREATE", label(kind) + ": добавлено «" + name + "»");
        return byId(id);
    }

    @PutMapping("/{id}")
    public Map<String, Object> update(@PathVariable Long id, @RequestBody Map<String, Object> body) {
        Map<String, Object> before = byId(id);
        String name = name(body);
        boolean active = !Boolean.FALSE.equals(body.get("is_active"));
        jdbc.update("""
            UPDATE lookup_values SET name = :n, is_active = :a, requires_note = :rn, updated_at = NOW() WHERE id = :id
        """, new MapSqlParameterSource().addValue("n", name).addValue("a", active)
                .addValue("rn", Boolean.TRUE.equals(body.get("requires_note"))).addValue("id", id));
        auditLogService.log("LOOKUP", id, "UPDATE", label(String.valueOf(before.get("kind"))) + ": «"
                + before.get("name") + "» → «" + name + "»" + (active ? "" : " (выключено)"));
        return byId(id);
    }

    private Map<String, Object> byId(Long id) {
        return jdbc.queryForList(
                "SELECT id, kind, code, name, sort_order, is_active, requires_note FROM lookup_values WHERE id = :id",
                Map.of("id", id)).stream().findFirst()
                .orElseThrow(() -> new BusinessRuleException("Значение справочника не найдено"));
    }

    private static String name(Map<String, Object> body) {
        Object n = body.get("name");
        if (n == null || n.toString().isBlank()) throw new BusinessRuleException("Укажите название");
        return n.toString().trim();
    }

    private static String label(String kind) {
        return "CLIENT_SOURCE".equals(kind) ? "Каналы привлечения" : "Поводы обращения";
    }
}
