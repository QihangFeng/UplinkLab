package lab.uplink;

import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.server.ResponseStatusException;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.*;

class OperationsTest {
    @Test
    void hostSampleIsOptionalAndInputIsBounded() {
        JdbcTemplate db = mock(JdbcTemplate.class);
        when(db.queryForMap(anyString())).thenReturn(Map.of("pending", 3));
        var ops = new Operations(db);
        String initial = ops.metrics();
        assertTrue(initial.contains("uplink_pending 3\n"));
        assertFalse(initial.contains("free_slots"));
        ops.update(new Operations.Host(3, 2, 5, 0.4));
        assertThrows(ResponseStatusException.class, () -> ops.update(new Operations.Host(3, 4, 5, 0)));
        assertThrows(ResponseStatusException.class, () -> ops.update(new Operations.Host(3, 0, Double.NaN, 0)));
        assertTrue(ops.metrics().contains("uplink_free_slots 2\n"));
    }
}
