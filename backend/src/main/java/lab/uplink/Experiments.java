package lab.uplink;

import com.fasterxml.jackson.databind.JsonNode;
import java.util.Map;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import static org.springframework.http.HttpStatus.*;

@RestController
@RequestMapping("/experiments")
class Experiments {
    private final JdbcTemplate db;
    private final Contract contract;

    Experiments(JdbcTemplate db, Contract contract) {
        this.db = db;
        this.contract = contract;
    }

    @PostMapping
    @Transactional
    Map<String, UUID> submit(@RequestHeader("Idempotency-Key") String key, @RequestBody String yaml) {
        if (key.isBlank() || key.length() > 128 || yaml.length() > 512_000)
            throw new ResponseStatusException(BAD_REQUEST, "Invalid key or definition size");
        var plan = contract.invoke("plan", yaml);
        UUID id = UUID.randomUUID();
        int count = db.update("""
            INSERT INTO experiments(id,request_key,submitted,definition) VALUES(?,?,?,?::jsonb)
            ON CONFLICT (request_key) DO NOTHING
            """, id, key, yaml, plan.get("definition").toString());
        if (count == 0) {
            var previous = db.queryForMap("SELECT id,submitted FROM experiments WHERE request_key=?", key);
            if (!previous.get("submitted").equals(yaml))
                throw new ResponseStatusException(CONFLICT, "Request key reused with different input");
            return Map.of("id", (UUID) previous.get("id"));
        }
        int position = 0;
        for (JsonNode spec : plan.get("trials")) {
            db.update("INSERT INTO trials(id,experiment,position,spec) VALUES(?,?,?,?::jsonb)",
                    UUID.randomUUID(), id, ++position, spec.toString());
        }
        return Map.of("id", id);
    }

    @GetMapping("/{id}")
    JsonNode status(@PathVariable UUID id) {
        var records = db.queryForList("""
            SELECT jsonb_build_object('id',e.id,'definition',e.definition,'created',e.created_at,
                'trials', (SELECT jsonb_agg(jsonb_build_object('id',t.id,'trial',t.spec->'trial',
                    'state',t.state,'attempt',t.attempt,'owner',t.owner,'deadline',t.deadline,
                    'history',(SELECT jsonb_agg(a ORDER BY number) FROM attempts a WHERE a.trial=t.id))
                    ORDER BY t.position) FROM trials t WHERE t.experiment=e.id))::text
            FROM experiments e WHERE id=?
            """, String.class, id);
        if (records.isEmpty()) throw new ResponseStatusException(NOT_FOUND);
        return contract.parse(records.getFirst());
    }

    @GetMapping("/{id}/results")
    JsonNode results(@PathVariable UUID id) {
        var rows = db.queryForList("""
            SELECT coalesce((SELECT jsonb_agg(to_jsonb(r) || jsonb_build_object('spec',t.spec)
                ORDER BY t.position) FROM trials t JOIN results r ON t.id=r.trial
                WHERE t.experiment=e.id), '[]'::jsonb)::text FROM experiments e WHERE id=?
            """, String.class, id);
        if (rows.isEmpty()) throw new ResponseStatusException(NOT_FOUND);
        return contract.parse(rows.getFirst());
    }

    @DeleteMapping("/{id}")
    @Transactional
    JsonNode cancel(@PathVariable UUID id) {
        db.update("""
            UPDATE trials SET state='cancelled',deadline=null
            WHERE experiment=? AND state IN ('pending','running')
            """, id);
        db.update("""
            UPDATE attempts SET outcome='cancelled',ended=clock_timestamp()
            WHERE ended IS NULL AND trial IN (SELECT id FROM trials WHERE experiment=? AND state='cancelled')
            """, id);
        return status(id);
    }
}
