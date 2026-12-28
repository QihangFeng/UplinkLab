# Engineering notes

These observations come from local Linux network namespaces on one WSL2 host. Times refer to the trial's monotonic clock. Run IDs identify the local evidence under `runs/`, which is excluded from Git. Commands below reproduce the scenarios. TCP timings and process startup costs vary.

## An idle worker held an execution slot

**Found while adding host metrics.** A [worker](../native/apps/worker.cpp) takes a file lock before requesting a trial. Otherwise two workers could claim more work than the host can run. When the queue was empty, the worker slept for 400 ms before leaving the lock's scope. An idle worker could make the only available slot look busy and delay other workers.

**Change and check.** Release the lock before sleeping. Keep the scope-based cleanup for active work and exceptions. The [host limit test](../tests/service_check.py) starts two workers on separate schedulers with one shared slot. It verifies that their attempt intervals never overlap. Once both results arrive, it checks Linux file locks 15 times over 600 ms. More than half the samples must show a free slot, allowing brief locks during a claim.

**Reproduce.** Follow the [service setup](service.md) and run `python3 tests/service_check.py Service.test_host_limit -v`. A single busy sample cannot distinguish a claim from a running trial. Compare the slot graph with the database's running count.

## A unit mismatch flattened the gateway charts

**Observed in the browser.** The weighted-demand replay reported several Mbps of TCP goodput, but the line appeared nearly flat at zero. The axis extended to 1,000 on one panel and 6,000 on the other. Those numbers matched the initial gateway limits in kbit/s. The traces had been converted to Mbps, while one input to the axis maximum still used kbit/s.

The [comparison view](../frontend/src/Compare.tsx) now converts the initial limit before selecting the domain. The [Playwright regression check](../frontend/e2e/replay.spec.ts) reads the rendered tick labels on both panels of the 12 Mbps scenario. It failed against the original build with an upper tick of 6,000 and passed after the conversion. Checking the summary alone had missed the plotting error.

## A controller restart left both gateways at their fallback rates

**Observed during fault injection.** The [shared scenario](../experiments/scenarios/shared.yaml) deliberately stops the controller at five seconds and starts a new generation at six seconds. The unexpected part was how long it took the gateways to accept new grants.

In the weighted-demand trial, both agents entered fallback around 5.43 s. The worker launched generation 2 at 6.003 s, but neither gateway installed its first new grant until after 9 s. Watching the controller PID alone would have understated the interruption by about three seconds.

The [agent](../native/apps/shared.cpp) originally kept its existing gRPC channel across the outage. The revised agent drops the old stub when the Unix socket disappears, waits for the socket to return, and creates a channel with its own connection state. A short RPC deadline bounds waiting. The [controller](../native/apps/controller.cpp) now logs when the server starts accepting connections. Each gateway still checks generation, version and expiry before changing its Linux shaper.

| Weighted-demand timing | Initial run | Revised run |
|---|---:|---:|
| Generation 2 launched | 6.003 s | 6.003 s |
| Server ready | Uninstrumented | 6.151 s |
| First generation 2 grant applied at A | 9.029 s | 6.161 s |
| First generation 2 grant applied at B | 9.025 s | 6.162 s |

**Interpretation.** The new run shows about 149 ms of server startup and another 11 ms until both gateways applied a grant. The change is consistent with delayed reconnects. The original server-ready timestamp is missing, so we cannot attribute the entire initial gap to gRPC. This measures first contact with the new generation. The first grant may still be conservative while the controller reconciles both agents.

**Evidence.** Trial 2 in `08284c97-8549-41fc-942f-c24ce8f6132c` and `bb3b8b53-fa93-4a87-965d-da4f85d836b0`. Compare `controller` and `gateways[].decisions` in `2.json` with `2.events`. These are diagnostic traces. Both batches had an excluded comparison block for the independent issue below.

## A late send looked like a healthy network delivery

**Observed measurement issue.** In the revised run, gateway A's fixed-cap alarm 192 was scheduled at 3,840,000 µs. It went out at 3,869,530 µs and arrived 11,357 µs later. A delay chart starting at the actual send would show normal delivery. The workload generator had already missed the next 20 ms slot. Alarm 193 followed roughly 12 µs later.

The [analyzer](../experiments/report.py) compares each send timestamp with its sequence number times 20,000 µs. If an alarm slips a whole slot, it excludes the entire window and repetition across policies. A lost or late arrival with a valid send remains a measured miss. Keeping these cases separate prevents one policy from being compared against a different set of workloads.

**Trade-off.** Discarding a block costs valid trials too. The raw JSON and events remain available for diagnosis. These samples establish scheduling slippage. They do not identify which host process or kernel event caused it.

**Reproduce the check.** Run `python3 -m unittest discover -s tests`. The raw-measurement fixture covers inclusive deadlines, late and lost alarms, then moves a send by one slot. For live evidence, compare `3.json` in the revised run with its `report.md`.

## Installed limits briefly exceeded a valid allocation budget

**Observed in a complete matched block.** The provider rate fell from 12 to 8 Mbit/s. Both adaptive controllers computed allocations within the new budget. Linux still enforced the old gateway ceilings until each agent received a grant and applied it. Treating a proposed limit as an installed limit would hide that interval.

The [budget analyzer](../experiments/shared.py) merges the provider's rate acknowledgments with the gateways' application timestamps and integrates over the resulting intervals. A unit test uses a 4 Mbit/s drop followed by reductions after 100 and 250 ms. It expects 250 ms above budget with a peak excess of 4 Mbit/s.

| Policy | TCP goodput before demand shift | Time above budget | Alarms on time across both gateways |
|---|---:|---:|---:|
| Fixed caps | 7.700 Mbit/s | 3,999.9 ms | 830 / 1,200 |
| Equal shares | 7.523 Mbit/s | 58.2 ms | 1,200 / 1,200 |
| Weighted demand | 11.013 Mbit/s | 60.6 ms | 1,200 / 1,200 |

All three reached the same peak excess of 4 Mbit/s. Its duration differed by almost four seconds. The early goodput column covers only the first three seconds, when A was lightly loaded. Over the full trial, A averaged 2.918 Mbit/s under the 1:2 weighted policy versus 3.911 Mbit/s under equal shares. Higher aggregate throughput can come at one gateway's expense.

**Separate fault check.** Expiry alone cannot protect a gateway from an old grant that is still valid. In `Service.test_shared_uplink`, each agent saved a higher grant and replayed it through the enforcement path immediately after a reduction. Both agents rejected the lower version while its expiry was still in the future. The test checks the rejected ceiling against the installed one, then verifies that both gateways recover under generation 2. The delay is injected at the client.

**Evidence.** Run `b91c439a-221f-43c6-a0b7-f8a5ab3df26c` was the first complete block after two exclusions. The same 20 ms sender check applied to all three runs. These numbers describe one synthetic scenario, including a planned outage for the adaptive policies. They do not measure sustained overload on a physical link. Run `python3 -m experiments run experiments/scenarios/shared.yaml` and compare the [gateway timelines](gateways.md).

## Two workers could finish the same trial

**Injected failure.** The [takeover test](../tests/service_check.py) freezes worker A with SIGSTOP after its native child starts. The TCP and UDP sockets continue running. A cannot renew its database lease. B claims the same trial through a second scheduler. The test stops A's preferred scheduler, waits for B's result and resumes A.

A worker ID alone cannot distinguish successive owners of a trial. A request retry after a lost HTTP response also needs different handling from a conflicting submission. The [scheduler](../backend/src/main/java/lab/uplink/Workers.java) locks the trial row, checks the worker, attempt number and database deadline, and stores a receipt with the evidence digest. The result table has a unique trial key. Each change to ownership and history occurs in a transaction.

**Observed outcome.** The test recorded an expired attempt and an accepted attempt. A's late return was rejected. Repeating B's submission returned its original receipt. Changing the events returned HTTP 409. The result count stayed at one. This gives at most one accepted result per trial. Duplicate execution still consumes resources.

**Reproduce.** Follow the [service setup](service.md), then run `python3 tests/service_check.py Service.test_takeover -v`. Both schedulers share one PostgreSQL database. Database failover and multi-host scaling remain untested.

## Better alarm delivery came with a throughput cost

**Controlled comparison.** A [30-second FjordLink window](../experiments/profiles/fjordlink.yaml) drove the same provider rate sequence for three fresh TCP uploads. Each policy received 1,500 alarms with a 30 ms deadline.

| Queue | On time | P99 delivered delay | TCP payload |
|---|---:|---:|---:|
| FIFO | 50.93% | 39.999 ms | 45.288 Mbit/s |
| Strict priority | 100% | 10.928 ms | 43.893 Mbit/s |
| DRR | 100% | 11.028 ms | 43.630 Mbit/s |

FIFO delivered the most TCP payload in this window. Both two-class queues delivered every alarm on time. The two-class setup also changes how the 100-packet buffer is split. These results describe the tested queue configurations. They cannot isolate scheduling discipline from buffer partitioning or establish a universal ranking.

**Evidence.** Run `e24f8fc8-be17-45aa-9531-30df538d4533`. Use `python3 -m experiments run experiments/scenarios/fjordlink.yaml` to repeat it. The link rates come from measured UDP throughput. TCP sends and acknowledgments are generated live, so the upload can adapt to each queue.
