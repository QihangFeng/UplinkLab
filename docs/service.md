# Local experiment service

Use a trusted Linux development host. The unauthenticated API binds to loopback. Keep it private. Run all commands from the repository root. The scheduler uses Java 21, Maven 3.9, PostgreSQL and the same Python environment as the standalone runner. The C++ worker also needs libcurl and nlohmann-json development packages.

```sh
cmake -S native -B build -DCMAKE_BUILD_TYPE=Release -DUPLINK_WORKER=ON
cmake --build build --parallel 4
mvn -f backend/pom.xml package
```

### Portable WSL toolchain on this laptop

For the locally extracted Ubuntu packages, use the following shell settings before building all components. They last for the current shell only. The Maven cache and toolchain are under `D:\DevTools\UplinkLab-WSL`. Keep the library path active for the shared-uplink executable.

```sh
dev=/mnt/d/DevTools/UplinkLab-WSL
tools="$dev/usr"
export JAVA_HOME="$dev/jdk21"
export PATH="$JAVA_HOME/bin:$dev/apache-maven-3.9.11/bin:$tools/lib/postgresql/18/bin:$tools/bin:$PATH"
export MAVEN_OPTS="-Dmaven.repo.local=$dev/m2"
export LD_LIBRARY_PATH="$tools/lib/x86_64-linux-gnu${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
export LIBRARY_PATH="$tools/lib/x86_64-linux-gnu"
export CPLUS_INCLUDE_PATH="$tools/include:$tools/include/x86_64-linux-gnu"
export PKG_CONFIG_PATH="$tools/lib/x86_64-linux-gnu/pkgconfig"
export PKG_CONFIG_SYSROOT_DIR="$dev"
cmake -S native -B build -DCMAKE_BUILD_TYPE=Release -DUPLINK_WORKER=ON -DUPLINK_GATEWAYS=ON \
  -DCMAKE_PREFIX_PATH="$tools" -DCURL_LIBRARY=/usr/lib/x86_64-linux-gnu/libcurl.so.4
cmake --build build --parallel 4
mvn -f backend/pom.xml package
```

## Start the service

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

## Failover and host slots

Start a second scheduler with the same database and a different port. Start each worker once. List its preferred scheduler first.

```sh
java -jar backend/target/scheduler-0.1.0.jar --server.port=8081
build/uplink-worker http://127.0.0.1:8080 a http://127.0.0.1:8081
build/uplink-worker http://127.0.0.1:8081 b http://127.0.0.1:8080
```

The default is one active trial across workers sharing the Linux account and /tmp. Use the same `UPLINK_SLOTS` value in all worker shells. Two slots allow testing overlapping execution. The cap reserves capacity before claiming work. Standalone runs bypass these locks.

PostgreSQL locks an eligible trial with `FOR UPDATE SKIP LOCKED`. The default lease is 12 seconds with heartbeats every four seconds. Ownership checks use database time. A worker retries a lost result response through another scheduler. A retry by the same worker and attempt gets the original receipt when its evidence matches the stored PostgreSQL JSONB value. Object field order can change. The raw measurement and event log strings must match exactly. Mismatched owner, attempt or evidence returns HTTP 409. An ambiguous claim is left to expire. The next poll can reclaim expired work. Reported failures back off for one second per attempt. Three unsuccessful attempts exhaust a trial. If a worker dies, the kernel signals its child. An independent timer bounds the child's lifetime if the worker stalls.

The takeover test pauses worker A's management process, lets B reclaim its trial, stops A's preferred scheduler and resumes A. Inspect `history` for expired and accepted attempts and a late rejection timestamp. A separate test runs two workers with a single shared slot and checks their execution intervals. See [operations](operations.md) for the Docker and Grafana setup and [validation](validation.md) for the fault results and parallel benchmarks.

CI runs the scheduler against a temporary PostgreSQL cluster. The claim race uses two scheduler processes. The result takeover check uses HTTP clients with two worker identities and the first recorded FIFO upload. It verifies that stale submissions fail before and after acceptance, identical retries return the same receipt, and conflicting retries leave the saved measurements intact. The full C++ worker tests run locally.

For an independent check, put PostgreSQL's `initdb` and `pg_ctl` on PATH, use Python 3.11+ and run `python3 tests/service_check.py -v` as a regular user. The test owns a temporary password-protected cluster, launches the packaged application, and stops its processes on exit. Logs go under `build/`.
