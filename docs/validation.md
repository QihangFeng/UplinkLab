# Phase 1 validation

**Keep one active trial by default.** On this four-CPU WSL2 host, two slots increased completed trials per minute by 47–49% and passed both comparisons. Three slots nearly tripled throughput, but the first comparison measured a 9.3 percentage point drop in FIFO on-time delivery. Use two slots for this short workload when throughput matters. Recheck other hardware and longer workloads before raising their limit.

## How much parallel work is safe?

The [benchmark](../tests/benchmark.py) runs three C++ workers against a private Spring Boot scheduler and PostgreSQL cluster. Each block has one trial per policy. The [quick profile](../experiments/scenarios/quick.yaml) is shortened to one second at each of 12, 4 and 12 Mbps. Each trial sends 150 alarms. The rate covers the time from database submission to the last attempt ending, including worker startup. Peak overlap uses attempt start and end times. Two slots require two waves for three trials, so these numbers describe short batches.

Both runs completed all 12 blocks and all 36 trials on the first attempt. The ranges below cover the three blocks in each cell. FIFO misses are medians out of 150. Strict priority and DRR had no misses in these trials.

| Slots | Initial trials/min (range) | Repeat trials/min (range) | FIFO misses, initial / repeat |
|---|---:|---:|---:|
| 1, control | 13.29 (11.92–13.33) | 13.30 (13.29–13.31) | 52 / 52 |
| 1, monitored | 13.30 (13.10–13.30) | 13.34 (13.32–13.40) | 52 / 52 |
| 2, monitored | 19.61 (19.51–19.88) | 19.90 (19.63–19.90) | 52 / 52 |
| 3, monitored | 38.75 (38.10–39.07) | 38.80 (38.66–39.21) | 66 / 52 |

The first three-slot FIFO trials missed 67, 66 and 52 deadlines. All three repeats missed 52. This disagreement limits the recommendation. The experiment does not identify the cause. Median FIFO P99 delay stayed near 264 ms even as the number of missed deadlines changed.

**Monitoring cost.** Monitored blocks posted one host sample and fetched scheduler metrics about once per second. On the repeat, serial throughput differed by +0.3% from the control. Three blocks cannot resolve such a small effect. This measures the incremental sampling and HTTP requests only. It does not measure the full cost of Grafana or Prometheus. A Docker image build overlapped the last initial control. FIFO sender P99 lateness reached 13.232 ms in that block. We retained the initial measurements and repeated the entire matrix without a concurrent build.

## Decision rule

Use the same three queue configurations and a 100 ms deadline. Repeat each setting with seeds 42–44 in shuffled block order. The one-slot control omits the host sampler and scheduler scrapes. Network measurements remain enabled throughout.

Accept a limit only if all three blocks finish without retries, the observed peak reaches the requested concurrency, and no queue changes its on-time delivery rate by more than five percentage points or its TCP goodput by more than 5% relative to the monitored serial median. Compare medians per queue. Treat configurations within five percentage points on delivery as tied. Reject a reversal outside that tie band or a median sender P99 lateness above 5 ms (one quarter of an alarm interval). Require the setting to pass both runs. These tolerances apply to this project.

Recalculate from the checked-in [initial](measurements/initial.jsonl) and [repeat](measurements/repeat.jsonl) summaries using Python alone. The [environment](measurements/environment.json) was identical for both runs. The revision identifies the base checkout during development. The binary hashes identify the actual executables. Each block links to its local raw evidence by SHA-256.

```sh
python3 tests/benchmark_report.py docs/measurements/initial.jsonl
python3 tests/benchmark_report.py docs/measurements/repeat.jsonl
```

## Do the policies still help?

### A later FjordLink window

The [later upload](../experiments/profiles/later.yaml) starts 20 seconds after the [first window](../experiments/profiles/fjordlink.yaml) ends. Each is a distinct 30-second measurement from the same collection. We kept the 30 ms deadline and the same queue configurations. Both later blocks passed timing checks.

| Queue | First window, on time | Later window, on time by repeat | Later TCP Mbps by repeat |
|---|---:|---:|---:|
| FIFO | 764/1,500 | 253 / 154 of 1,500 | 31.447 / 30.637 |
| Strict priority | 1,500/1,500 | 1,500 / 1,500 of 1,500 | 30.520 / 30.942 |
| DRR | 1,500/1,500 | 1,498 / 1,500 of 1,500 | 30.413 / 31.597 |

Strict priority met every deadline in the three observed trials. The TCP goodput leader changed between repeats. The later window ran during other development work. These nearby samples support a comparison of the tested queue configurations only. The two-class queues also split the buffer differently. See the [first recording](../frontend/public/replays/fjordlink.json) and local run `7e36f96c-6765-4a7e-b31d-7dbb35bac352`.

### Two gateways without an injected controller outage

The [clean comparison](../experiments/scenarios/shared-clean.yaml) varies only the allocation policy within each block. Gateway A initially has light demand. The provider drops from 12 to 8 Mbps at second four. Both blocks passed. Each pair below gives the two repeats.

| Allocation | Combined TCP Mbps in seconds 0–3 | Alarms on time across A and B | Installed limits above capacity, ms |
|---|---:|---:|---:|
| Fixed caps | 7.700 / 7.698 | 68.75% / 68.17% | 4,000.2 / 3,999.1 |
| Equal shares | 7.523 / 7.523 | 100% / 100% | 67.8 / 63.0 |
| Weighted demand | 11.013 / 11.010 | 100% / 100% | 78.2 / 74.5 |

Each trial sent 600 alarms per gateway with a 100 ms deadline. Weighted demand let B use spare capacity early. Over the full 12 seconds A received only 3.068 and 3.100 Mbps under weighting, compared with 4.137 Mbps both times under equal shares. Both adaptive policies briefly exceeded the new budget while updating limits. The overshoot describes applied ceilings. Actual TCP delivery is measured separately. Local run `d91fd704-e714-4fed-b0e3-d82d9f1bff4a`.

The [controller outage replay](../frontend/public/replays/shared.json) is a separate fault experiment. Follow the [gateway guide](gateways.md) to inspect expired grants, fallback and rejection of a delayed duplicate.

## Reproduce and diagnose

From the repository root, follow the [local stack guide](operations.md) to verify both schedulers and the dashboard with six real trials. For the isolated tests below, build both native targets and the local scheduler using the [service guide](service.md). Use Python 3.11+, put PostgreSQL's `initdb` and `pg_ctl` on PATH and stop other workers before testing. Run as a regular Linux user. Avoid concurrent builds.

```sh
python3 -m unittest discover -s tests
ctest --test-dir build --output-on-failure
python3 tests/service_check.py -v
python3 -m experiments run experiments/scenarios/later.yaml
python3 -m experiments run experiments/scenarios/shared-clean.yaml
python3 tests/benchmark.py
```

Run the benchmark twice for the same comparison. Pass each printed directory's `blocks.jsonl` to the report command above. The [experiment guide](experiments.md#compare-policies-from-yaml) explains how to export, rerun and verify the original reports.

| Check | Observed outcome |
|---|---|
| Two schedulers claim one trial | One HTTP 200 and one 204. With a three-second test lease, the survivor reclaimed the trial about 2.4 s after the winning scheduler exited. A late heartbeat returned 409. |
| Pause the first worker | The replacement result was accepted 4.51 s after reassignment. The first worker's late submission could not change it. See [attempt history](../frontend/public/replays/recovery.json) for an earlier captured example. |
| Drop a committed result response | The worker retried and received the original receipt. The trial retained one accepted result. |
| Compare the viewer and Python | In seconds [2, 4) of the first capacity drop, both counted 100 alarms and 954,232 TCP bytes per queue. FIFO delivered two on time and lost one. The other two delivered all 100 on time. Run `npm --prefix frontend test` alongside the Python tests. |

Recovery times above are single observations. Both schedulers share one PostgreSQL instance. Database failover and multi-host scaling remain untested.

## Reproducing the quick scenario

We rebuilt all native targets from a clean archive of `3249d37`. The [quick scenario](../experiments/scenarios/quick.yaml) runs two matched blocks of three six-second trials. This check was separate from the 72 shorter benchmark trials. Each of the first three invocations retained only its second block and returned a nonzero exit code.

| Local run | Why the report excluded the first block |
|---|---|
| `4070ea5d-559f-4ed0-b3fe-4f76bb14dfdd` | The 4 Mbps change was requested at 2.000116 s and applied at 2.898094 s. The limit is 250 ms after the scheduled change. |
| `1cef6394-8cae-4570-b283-c9006bf560ef` | Alarm 7 was sent 51.438 ms late, beyond its 20 ms send slot. |
| `ea5ec0bd-1f51-4319-a7b0-3dab41bf8a84` | Two trials failed the sender timing or sequence check. Linux CPU pressure averaged 19.39% over the ten seconds before the launch sequence and 0.23% at the end. |

The delays are consistent with a busy host. The observations cannot attribute them to a specific process. Check the numbered events file for a late rate change and the raw alarm timestamps for a late sender. Counting these failures as network deadline misses would penalize a policy for a change in the experiment itself.

### Two complete reruns

We kept the original evidence and used `python3 -m experiments rerun runs/4070ea5d-559f-4ed0-b3fe-4f76bb14dfdd` twice from the archive directory. Both reruns passed both blocks. The definition, profile, trial order and native executable matched the original. The only environment flag that changed was the parent repository's Git status while these notes were being edited.

| Local rerun | Largest rate change delay | Largest sender delay | FIFO on time | Strict priority on time | DRR on time |
|---|---:|---:|---:|---:|---:|
| `c346776f-6c9a-4343-83c4-9e09ff5b519e` | 2.439 ms | 0.786 ms | 373/600 | 600/600 | 600/600 |
| `09ed6fef-9a01-4f69-832f-abbb8cd679da` | 2.445 ms | 0.895 ms | 375/600 | 600/600 | 600/600 |

All 24 rate changes and 3,600 alarm sends met the original 250 ms and 20 ms timing limits, respectively. The 100 ms delivery deadline is a separate outcome. FIFO met it for 62.3% of alarms across the two complete reruns. Both saved reports regenerated byte for byte from the raw measurements.
