# Running and diagnosing UplinkLab

Use a trusted local machine. The web services listen on loopback. Only the native worker creates network namespaces. The scheduler and Grafana endpoints have no user authentication for viewing lab data. Keep the ports private.

## Start the local stack

With Docker Compose v2 or newer, Python 3 and the Docker engine running, use the repository root.

```sh
python3 deploy/configure.py
docker compose up --build -d --wait
docker compose ps
```

On Windows use `python` in PowerShell. The first command creates random database and Grafana credentials in the ignored `.env` file. Keep them with the database. Existing files are left untouched. The first scheduler initializes the schema before the other starts. PostgreSQL has a named volume and no published port.

Open [Grafana](http://127.0.0.1:3000/d/uplinklab/uplinklab-operations) as a viewer and check [Prometheus targets](http://127.0.0.1:9090/targets). Both schedulers should be up. The dashboard can take two scrapes to populate. Run `docker compose down` to stop this project while retaining the database. Local metrics history is disposable.

```mermaid
flowchart LR
    Lab[Local viewer or CLI] -->|Submit and inspect| API
    subgraph Docker Compose
        API[Spring Boot A and B] -->|Claims, leases and receipts| DB[(PostgreSQL)]
        Prom[Prometheus] -->|Scrape both replicas| API
        Grafana -->|Query| Prom
    end
    subgraph Linux worker host
        W[C++ workers] -->|Run in namespaces| T[Router or gateway trial]
        H[Host sampler] -->|Slots and CPU pressure| API
    end
    W -->|Claim, renew and submit| API
```

## Connect the Linux worker

From the repository root in Linux or Ubuntu under WSL2, follow the [build requirements](experiments.md#build-on-linux-or-wsl2), [worker dependencies](service.md) and [gateway dependencies](gateways.md). Compose already supplies the Java runtimes and PostgreSQL.

```sh
cmake -S native -B build -DCMAKE_BUILD_TYPE=Release -DUPLINK_WORKER=ON -DUPLINK_GATEWAYS=ON
cmake --build build --parallel 4
curl -fsS http://127.0.0.1:8080/metrics
curl -fsS http://127.0.0.1:8081/metrics
```

Before starting any other workers, run `python3 tests/stack_check.py` on an idle stack. It starts a temporary worker and sampler, submits six trials through one replica, reads the results through the other and checks the dashboard queries. The completed batch remains in PostgreSQL.

For ongoing use, run the following commands in separate Linux terminals. Keep the same `UPLINK_SLOTS` setting across local workers and the sampler. An additional worker needs a distinct name. The default is one active trial per host.

```sh
python3 deploy/host.py
build/uplink-worker http://127.0.0.1:8080 worker-a http://127.0.0.1:8081
```

Submit a batch from the [local viewer](viewer.md#run-a-new-experiment) or the [HTTP example](service.md#start-the-service). Open the experiment status to see the trial IDs, attempt numbers, owners and outcomes. The two schedulers share the same database, so a batch submitted on 8080 can be inspected on 8081. Stop the worker and sampler with Ctrl+C.

## Diagnose a slow run

| Observation | What to check |
|---|---|
| The queue grows and the oldest submission ages | Check the scheduler health lines. If slots remain free, inspect worker connectivity. Zero free slots mean another worker holds the lock, including during claims. |
| Expired attempts increase | Find the trial in the status history. Check its previous owner and whether another attempt finished. Recovery measures from recorded expiry at reassignment to acceptance. |
| Rejected attempts increase | Inspect the attempt number and receipt. A stale or conflicting submission cannot overwrite the accepted result. One attempt counts once even after multiple conflicts. |
| CPU pressure and wake-up delay rise | Inspect sender timing and rate changes in the trial evidence. Repeat serially before attributing a miss to the queue policy. |
| The last single-router trial missed alarms | Inspect the result's deadline, lost packets and delay distribution. A completed experiment can measure a poor policy. |

For one trial, filter the structured scheduler logs by its UUID.

```sh
docker compose logs scheduler-a scheduler-b | grep 'REPLACE_WITH_TRIAL_ID'
```

Both replicas expose the same durable counts. The dashboard combines them with max or min instead of adding them. The pending age starts at experiment submission, including retry delays. The worker sampler reads Linux file locks and the 10-second CPU pressure average from `/proc`. It measures wake-up lateness against a one-second sleep. These samples disappear after six seconds without updates. Missing host data is unknown. Neither the sampler nor a rate graph can establish the cause of an individual packet delay.

See [validation](validation.md) for fault injection and throughput measurements. Run fault tests against their isolated database with other native workers stopped.
