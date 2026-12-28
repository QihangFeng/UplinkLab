package lab.uplink;

import java.time.Instant;
import java.util.Map;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;
import static org.springframework.http.HttpStatus.BAD_REQUEST;

@RestController
class Operations {
    private final JdbcTemplate db;
    private volatile Sample latest;

    Operations(JdbcTemplate db) {
        this.db = db;
    }

    record Host(int slots, int free, double cpuPressure, double wakeupMs) {}
    record Sample(Host host, Instant received) {}

    // The Linux workers may run outside Docker. Never substitute container CPU data.
    @PostMapping("/operations/host")
    void update(@RequestBody Host host) {
        if (host.slots < 1 || host.slots > 64 || host.free < 0 || host.free > host.slots ||
                !Double.isFinite(host.cpuPressure) || host.cpuPressure < 0 || host.cpuPressure > 100 ||
                !Double.isFinite(host.wakeupMs) || host.wakeupMs < 0)
            throw new ResponseStatusException(BAD_REQUEST);
        latest = new Sample(host, Instant.now());
    }

    @GetMapping(value = "/metrics", produces = "text/plain; version=0.0.4")
    String metrics() {
        // These gauges describe shared database state. Do not sum across replicas.
        Map<String, Object> values = db.queryForMap("""
            SELECT count(*) FILTER (WHERE state='pending') AS pending,
                   count(*) FILTER (WHERE state='running') AS running,
                   count(*) FILTER (WHERE state='failed') AS failed,
                   coalesce(max(extract(epoch FROM (now()-created_at)))
                       FILTER (WHERE state='pending'),0) AS oldest_pending_seconds,
                   (SELECT count(*) FROM attempts WHERE outcome='expired') AS expired_attempts,
                   (SELECT count(*) FROM attempts WHERE rejected_at IS NOT NULL) AS rejected_attempts,
                   (SELECT extract(epoch FROM r.accepted-a.ended)
                      FROM attempts a JOIN results r ON r.trial=a.trial
                     WHERE a.outcome='expired' ORDER BY r.accepted DESC,a.number DESC LIMIT 1)
                     AS last_recovery_seconds,
                   (SELECT (metrics->>'sent')::int - (metrics->>'on_time')::int
                      FROM results WHERE metrics->>'on_time' IS NOT NULL ORDER BY accepted DESC LIMIT 1)
                     AS last_router_misses
              FROM trials JOIN experiments ON experiment=experiments.id
            """);
        var out = new StringBuilder();
        values.forEach((key, value) -> {
            if (value != null) gauge(out, key, value);
        });
        var sample = latest;
        if (sample != null && sample.received.isAfter(Instant.now().minusSeconds(6))) {
            gauge(out, "slots", sample.host.slots);
            gauge(out, "free_slots", sample.host.free);
            gauge(out, "cpu_pressure_percent", sample.host.cpuPressure);
            gauge(out, "wakeup_ms", sample.host.wakeupMs);
        }
        return out.toString();
    }

    private static void gauge(StringBuilder out, String name, Object value) {
        out.append("# TYPE uplink_").append(name).append(" gauge\n")
           .append("uplink_").append(name).append(' ').append(value).append('\n');
    }
}
