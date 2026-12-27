# Local experiment service

Use a trusted Linux development host. The unauthenticated API binds to loopback. Keep it private. Run all commands from the repository root. The scheduler uses Java 21, Maven 3.9, PostgreSQL and the same Python environment as the standalone runner. The C++ worker also needs libcurl and nlohmann-json development packages.

```sh
cmake -S native -B build -DCMAKE_BUILD_TYPE=Release -DUPLINK_WORKER=ON
cmake --build build --parallel 4
mvn -f backend/pom.xml package
```

Set `UPLINK_DB` to a JDBC URL such as `jdbc:postgresql://127.0.0.1:5432/uplinklab`. Set `UPLINK_USER` and `UPLINK_PASSWORD` for a dedicated database where that user can create tables. Spring creates missing tables on startup. Start the service and worker in separate terminals.

```sh
java -jar backend/target/scheduler-0.1.0.jar
build/uplink-worker http://127.0.0.1:8080 local-1
```

Submit a self-contained definition. Only the local CLI reads profile paths. Reuse a request key with the exact same input to recover an experiment ID. Change the key for a new batch.

```sh
api=http://127.0.0.1:8080/experiments
python3 -m experiments export experiments/scenarios/quick.yaml | \
  curl -fsS -H 'Content-Type: application/yaml' -H 'Idempotency-Key: demo-1' --data-binary @- "$api"
id=REPLACE_WITH_EXPERIMENT_ID
curl -fsS "$api/$id" | python3 -m json.tool
curl -fsS "$api/$id/results" > build/results.json
curl -fsS -X DELETE "$api/$id"
```

Status includes each trial and its attempts. Results include only accepted measurements and their recomputed metrics. DELETE cancels unfinished trials and preserves completed evidence. A running worker observes cancellation on renewal or completion. The scheduler calls the Python contract on submission and result validation. The worker starts the native trial in fresh namespaces and sends raw observations back over HTTP.

For an independent check, put PostgreSQL's `initdb` and `pg_ctl` on PATH, use Python 3.11+ and run `python3 tests/service_check.py -v` as a regular user. The test owns a temporary password-protected cluster, launches the packaged application, and stops its processes on exit. Logs go under `build/`.
