package lab.uplink;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.TimeUnit;
import org.springframework.stereotype.Component;
import org.springframework.web.server.ResponseStatusException;

import static org.springframework.http.HttpStatus.*;

@Component
class Contract {
    final ObjectMapper mapper;

    Contract(ObjectMapper mapper) { this.mapper = mapper; }

    JsonNode parse(String value) {
        try {
            return mapper.readTree(value);
        } catch (IOException e) {
            throw new IllegalStateException("Invalid stored JSON", e);
        }
    }

    // Use the same parser and evidence checks as the standalone runner. Only
    // the command name crosses argv. All submitted content travels on stdin.
    JsonNode invoke(String command, String input) {
        try {
            var process = new ProcessBuilder("python3", "-m", "experiments.protocol", command)
                    .redirectErrorStream(true).start();
            try {
                var output = java.util.concurrent.CompletableFuture.supplyAsync(() -> {
                    try { return process.getInputStream().readAllBytes(); }
                    catch (IOException e) { throw new java.io.UncheckedIOException(e); }
                });
                try (var stdin = process.getOutputStream()) {
                    stdin.write(input.getBytes(StandardCharsets.UTF_8));
                }
                if (!process.waitFor(10, TimeUnit.SECONDS))
                    throw new ResponseStatusException(SERVICE_UNAVAILABLE, "Contract timeout");
                String text = new String(output.join(), StandardCharsets.UTF_8);
                if (process.exitValue() != 0)
                    throw new ResponseStatusException(BAD_REQUEST, text.substring(0, Math.min(300, text.length())));
                return parse(text);
            } finally {
                process.destroyForcibly();
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException(e);
        } catch (IOException e) {
            throw new IllegalStateException("Cannot launch experiment contract", e);
        }
    }
}
