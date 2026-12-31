package lab.uplink;

import com.fasterxml.jackson.databind.JsonNode;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;
import java.util.Map;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import static org.springframework.http.HttpStatus.*;

@RestController
@RequestMapping("/work")
class Workers {
    private static final org.slf4j.Logger log = org.slf4j.LoggerFactory.getLogger(Workers.class);

    private static void event(UUID trial, int attempt, String action) {
        log.atInfo().addKeyValue("trial", trial).addKeyValue("attempt", attempt)
            .addKeyValue("action", action).log("trial={} attempt={} action={}", trial, attempt, action);
    }

    private final JdbcTemplate db;
    private final Contract contract;
    private final int lease;
    private final int maxAttempts;

    Workers(JdbcTemplate db, Contract contract, @Value("${uplink.lease-seconds}") int lease,
            @Value("${uplink.max-attempts}") int maxAttempts) {
        this.db = db;
        this.contract = contract;
        this.lease = lease;
        this.maxAttempts = maxAttempts;
    }

    record Worker(String worker) {}
    record Submission(String worker, int attempt, JsonNode evidence) {}

    @PostMapping("/claim")
    @Transactional
    ResponseEntity<?> claim(@RequestBody Worker worker) {
        if (worker.worker() == null || !worker.worker().matches("[a-zA-Z0-9._-]{1,80}"))
            throw new ResponseStatusException(BAD_REQUEST);
        var rows = db.queryForList("""
            SELECT id,attempt,spec::text FROM trials
            WHERE (state='pending' AND available<=clock_timestamp())
               OR (state='running' AND deadline<=clock_timestamp())
            ORDER BY available,position LIMIT 1 FOR UPDATE SKIP LOCKED
            """);
        if (rows.isEmpty()) return ResponseEntity.noContent().build();
        var row = rows.getFirst();
        var id = (UUID) row.get("id");
        int previous = (int) row.get("attempt");
        if (previous > 0) finishAttempt(id, previous, "expired");
        if (previous >= maxAttempts) {
            db.update("UPDATE trials SET state='failed', deadline=null WHERE id=?", id);
            return ResponseEntity.noContent().build();
        }
        int number = previous + 1;
        db.update("""
            UPDATE trials SET state='running',owner=?,attempt=?,
                deadline=clock_timestamp()+? * interval '1 second' WHERE id=?
            """, worker.worker(), number, lease, id);
        db.update("INSERT INTO attempts(trial,number,worker) VALUES(?,?,?)", id, number, worker.worker());
        event(id, number, "claimed");
        return ResponseEntity.ok(Map.of("id", id, "attempt", number, "lease", lease,
                "spec", contract.parse((String) row.get("spec"))));
    }

    private void finishAttempt(UUID id, int attempt, String outcome) {
        int changed = db.update("""
            UPDATE attempts SET ended=clock_timestamp(),outcome=?
            WHERE trial=? AND number=? AND ended IS NULL
            """, outcome, id, attempt);
        if (changed > 0) event(id, attempt, outcome.startsWith("failed") ? "failed" : outcome);
    }

    @PostMapping("/{id}/heartbeat")
    void renew(@PathVariable UUID id, @RequestBody Submission s) {
        int changed = db.update("""
            UPDATE trials SET deadline=clock_timestamp()+? * interval '1 second'
            WHERE id=? AND state='running' AND owner=? AND attempt=? AND deadline>clock_timestamp()
            """, lease, id, s.worker(), s.attempt());
        if (changed == 0) throw new ResponseStatusException(CONFLICT, "Lease lost");
    }

    @PostMapping("/{id}/fail")
    @Transactional
    void fail(@PathVariable UUID id, @RequestBody Submission s) {
        int changed = db.update("""
            UPDATE trials SET state=CASE WHEN attempt>=? THEN 'failed' ELSE 'pending' END,
                available=clock_timestamp()+attempt * interval '1 second', deadline=null
            WHERE id=? AND state='running' AND owner=? AND attempt=? AND deadline>clock_timestamp()
            """, maxAttempts, id, s.worker(), s.attempt());
        if (changed == 0) throw new ResponseStatusException(CONFLICT);
        var reason = String.valueOf(s.evidence());
        finishAttempt(id, s.attempt(), "failed: " + reason.substring(0, Math.min(500, reason.length())));
    }

    private static String digest(JsonNode evidence) {
        try {
            var bytes = evidence.toString().getBytes(StandardCharsets.UTF_8);
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    private ResponseStatusException reject(UUID id, Submission s) {
        event(id, s.attempt(), "rejected");
        db.update("""
            UPDATE attempts SET rejected_at=coalesce(rejected_at,clock_timestamp())
            WHERE trial=? AND number=? AND worker=?
            """, id, s.attempt(), s.worker());
        return new ResponseStatusException(CONFLICT, "Stale or conflicting result");
    }

    @PostMapping("/{id}/result")
    @Transactional(noRollbackFor = ResponseStatusException.class)
    Map<String, UUID> result(@PathVariable UUID id, @RequestBody Submission s) {
        if (s.evidence() == null || s.worker() == null) throw new ResponseStatusException(BAD_REQUEST);
        var rows = db.queryForList("""
            SELECT t.state,t.owner,t.attempt,t.spec::text,e.definition::text
            FROM trials t JOIN experiments e ON e.id=t.experiment WHERE t.id=? FOR UPDATE OF t
            """, id);
        if (rows.isEmpty()) throw new ResponseStatusException(NOT_FOUND);
        var row = rows.getFirst();
        if (!row.get("attempt").equals(s.attempt()) || !s.worker().equals(row.get("owner")))
            throw reject(id, s);
        if ("completed".equals(row.get("state"))) {
            // JSONB ignores object key order, including for rows written before
            // this check. The raw measurements and event log remain exact strings.
            var receipts = db.queryForList(
                    "SELECT receipt FROM results WHERE trial=? AND evidence=?::jsonb",
                    UUID.class, id, s.evidence().toString());
            if (receipts.isEmpty()) throw reject(id, s);
            return Map.of("receipt", receipts.getFirst());
        }
        if (!"running".equals(row.get("state"))) throw reject(id, s);
        var request = contract.mapper.createObjectNode();
        request.set("spec", contract.parse((String) row.get("spec")));
        request.set("definition", contract.parse((String) row.get("definition")));
        request.set("evidence", s.evidence());
        var metrics = contract.invoke("verify", request.toString());
        int changed = db.update("""
            UPDATE trials SET state='completed',deadline=null WHERE id=? AND deadline>clock_timestamp()
            """, id);
        if (changed == 0) throw reject(id, s);
        UUID receipt = UUID.randomUUID();
        db.update("""
            INSERT INTO results(trial,receipt,digest,evidence,metrics) VALUES(?,?,?,?::jsonb,?::jsonb)
            """, id, receipt, digest(s.evidence()), s.evidence().toString(), metrics.toString());
        finishAttempt(id, s.attempt(), "accepted");
        return Map.of("receipt", receipt);
    }
}
