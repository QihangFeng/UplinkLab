# UplinkLab — Distributed Network Emulation & Bandwidth Optimization Platform

**Project proposal · Qihang Feng**

**Status** — Project selection, technical research and laptop feasibility tests are complete. Application development has yet to begin.

**Environment** — One Windows laptop running Ubuntu under WSL2, with no paid infrastructure planned.

## Executive summary

The primary goal is to broaden my portfolio for Canadian new graduate software engineering roles. The project connects a Java backend, concurrent C++ software and Linux networking through a practical question. **When several gateways share a fluctuating uplink, how can an operator keep alarms on time while moving as much backup data as possible?**

**Phase 1 is the priority. Build and demonstrate the experiment platform using established policies.** The platform is a complete portfolio project once an engineer can reproduce a comparison, inspect the measurements and verify recovery after a failure. The public demo must work with the baselines alone.

**Phase 2 is a later extension.** Once baseline experiments expose a repeatable limitation, we can design our own bandwidth allocation algorithm and evaluate it through the same platform. Phase 1 can ship independently of that work.

An engineer selects a measured link profile, a workload, competing policies and service targets. The platform runs controlled experiments with live TCP connections and reports which configurations met the targets, where they failed and what they cost in useful throughput. If none qualifies, the report says so.

Both distributed layers belong to Phase 1. The scheduler coordinates experiments, while the bandwidth controller applies a selected policy inside one experiment.

| Layer | Decision | What correctness means |
| --- | --- | --- |
| **1. Experiment orchestration** | Which worker owns a trial, and which result can enter the report? | Work survives a process failure. Each completed trial contributes one accepted result, even if several attempts ran. |
| **2. Bandwidth coordination** | How much traffic may each gateway send through a shared provider link? | Agents enforce the selected baseline, reject obsolete grants and fall back predictably when the controller becomes unreachable. |

A worker runs **one complete network scenario per trial**, including all participating gateways. Adding a worker runs another independent trial. Adding a gateway changes the network being studied. This distinction makes it possible to test a controller outage without accidentally triggering a scheduler retry.

**A public, interactive live demo is a core deliverable.** A recruiter should be able to open it from the portfolio or repository README, inspect a bandwidth drop and understand a policy trade-off within a minute, without installing software or signing in.

## Motivation and portfolio fit

My existing work covers Python, AI agent evaluation, machine learning and robotics experiments, React and TypeScript, REST APIs, SQL, automated testing and Rust data structures. My coursework includes C++, Java, operating systems and networking. The gap is visible engineering work that connects those subjects in a running system.

Arista Networks’ Software Engineer New Grad role prompted the original discussion about C++ and Linux. A review of Canadian early-career roles also identified recurring demand for Java, Spring and backend services. Both directions appeared in my application history. The review did not establish a reliable percentage increase in job eligibility.

| Target roles | Evidence the project is designed to produce |
| --- | --- |
| Backend and platform engineering | A Spring Boot API, persisted experiments, transactional job assignment and recovery from worker failure |
| Full-stack engineering and data visualization | A React and TypeScript frontend, synchronized D3.js visualizations, tested data transformations and automated deployment |
| C++ and Linux systems engineering | Socket programming, concurrent traffic generation, resource ownership, timing and profiling |
| Networking and infrastructure | Reproducible congestion experiments, Linux traffic control and analysis of latency, loss and throughput |
| Distributed systems and performance engineering | Concurrent work claims, retry safety, versioned rate grants, fault injection and measured limits on parallel execution |
| Site reliability and DevOps | A reproducible Docker Compose environment, Prometheus metrics, Grafana dashboards and recovery timelines |

The strongest portfolio evidence is a working system whose design decisions, measurements and failure cases I can explain and reproduce.

## Use case and experimental controls

Consider a remote industrial site with a variable-rate satellite or cellular uplink. A backup upload can fill a queue just before an equipment alarm arrives. The operator wants alarms delivered promptly while still completing backups. The site is illustrative. No operator has supplied a production trace or validated these assumptions.

Two deployment arrangements lead to different engineering decisions.

| Arrangement | What the site controls | Experiment |
| --- | --- | --- |
| One managed edge router | The router can classify and schedule all traffic before the bottleneck. | Compare FIFO, strict priority and Deficit Round Robin (DRR) at that router. This is the simpler solution when all senders share one enforcement point. |
| Separate gateways sharing a provider uplink | Each gateway controls only its own traffic. The shared provider queue is outside the site's control. | Hold the local queueing policy constant and compare independent rate limits with coordinated allocation. Keep the provider queue unchanged. |

The workload uses small periodic UDP messages for alarms and a TCP backup transfer that can build a backlog. Application demand varies independently at each gateway. An example target requires at least 99% of generated alarms **at each gateway** to arrive within 100 ms, counting missing messages as failures. Among qualifying configurations, the operator prefers the highest aggregate TCP goodput. A gateway with too few samples is marked inconclusive. The target is illustrative.

## What the research established

### Netropy · Designing the experiment workflow

Apposite's [Netropy SD-WAN Tester](https://apposite-tech.com/products/netropy-sd-wan-tester/) combines traffic generation, WAN emulation, QoS testing and reporting through a browser and REST API. Its [Recorder](https://apposite-tech.com/netropy-recorder/) distinguishes measured delay and loss from user-defined sequences of impairments. The [emulator manual](https://apposite-tech.com/wp-content/uploads/2024/11/Netropy-5.0-usersguide-5c.pdf#page=24) documents queue selection, buffer settings and [per-path statistics](https://apposite-tech.com/wp-content/uploads/2024/11/Netropy-5.0-usersguide-5c.pdf#page=50). These sources describe product behavior. The proprietary scheduler's internals remain unknown.

**What UplinkLab adopts.** An engineer can save a reusable link profile, schedule a capacity drop, select policies and compare the results. Each profile identifies which values came from measurements and which events the engineer added. The local UI and REST API use the same experiment definition. The replay aligns the intended profile, the limits actually applied and the measured traffic, so a late rate change is visible.

### Stanford Pantheon · Designing repeatable comparisons

[Pantheon](https://github.com/StanfordSNR/pantheon) used a common wrapper interface to evaluate congestion control implementations on real paths and local Mahimahi emulators. Its [experiment runner](https://github.com/StanfordSNR/pantheon/blob/master/src/experiments/test.py) records metadata and supports repeated runs in randomized policy order. The [Pantheon paper](https://pantheon.stanford.edu/static/pantheon/documents/pantheon-paper.pdf) also tests whether measurement instrumentation changes the behavior being measured.

Stanford published the orchestration code separately. Observatory expands a [YAML experiment matrix](https://github.com/StanfordSNR/observatory/blob/master/src/scripts/experiments.yml) into jobs. Its [emulation scheduler](https://github.com/StanfordSNR/observatory/blob/master/src/scripts/run.py) uses an in-memory queue, launches remote commands over SSH in parallel batches and waits for the batch to finish. It then makes logs and analyses available for inspection. Stanford has [ended active support](https://pantheon.stanford.edu/).

**What UplinkLab adopts.** A versioned experiment definition, interchangeable policies, repeated comparisons, retained evidence and explicit measurement checks make a result auditable. UplinkLab applies these ideas to queueing and gateway allocation. Its own scheduler lets an available worker claim work from PostgreSQL while other trials continue. Recovery tests and throughput measurements will establish the benefits and costs of that choice.

### Other relevant systems

| Existing work | Implication for the project |
| --- | --- |
| [ns-3](https://www2.nsnam.org/docs/release/3.44/models/singlehtml/index.html), [OMNeT++](https://doc.omnetpp.org/manual/ch-run-sim) and [SEM](https://apps.nsnam.org/app/sem/) | General network simulation, parallel experiments and reuse of completed results are established capabilities. Linux emulation lets this project study how a live TCP stack responds to changes in queueing policy. |
| [CAKE-autorate](https://github.com/lynxthecat/cake-autorate) | A live router can adjust shaping rates from load and delay measurements. Our question concerns the comparative performance of candidate policies before deployment. |
| [ParaOptimizationNS3](https://github.com/NatLabRockies/ParaOptimizationNS3) | Parallel parameter search and optimization already exist. A small, transparent comparison is sufficient for this scope. |
| [Juniper Paragon Planner](https://www.juniper.net/documentation/us/en/software/paragon-automation23.2/paragon-planner-user-guide/topics/concept/ipmpls-class-of-service-overview.html) | Commercial tools already support QoS planning and comparisons of alternative queue settings. |

The proposed contribution is a small, inspectable workflow that connects measured uplink variation, live transport behavior, policy comparison and evidence of failure. An engineer should be able to inspect the exact interval where a recommendation breaks down and reproduce that trial locally.

## Phase 1 · Experiment platform

### Development milestones

**Build the isolated network first.** The laptop probe verified two namespaces and one TCP connection. The first implementation needs a router between the sender and receiver so we can control the queue independently of either endpoint. If a rate change is applied late or in the wrong direction, every later comparison can be misleading.

The first end-to-end check uses a synthetic rate change from 12 to 4 and back to 12 Mbit/s during one continuous upload. Existing Linux traffic tools are sufficient for this check. Record when each change was requested and applied, measure the receiver's throughput and verify cleanup after interruption. This gives the C++ implementation an independent reference in M2.

| Milestone | What we build | Evidence of completion |
| --- | --- | --- |
| **M1 · Linux network environment** | An isolated sender, router and receiver with virtual links, configurable rate, delay, jitter, loss and queue selection. | The rate change is visible at the receiver within documented tolerances. Normal exit and forced interruption leave no trial interfaces or namespaces behind. |
| **M2 · C++ traffic and measurement** | Concurrent UDP alarms and TCP uploads, sequence numbers, monotonic timestamps and structured results. | A congestion run reports delay, jitter, loss and TCP goodput. Known packet sequences verify the calculations, and an independent measurement checks the traffic rates. |
| **M3 · Standalone experiment framework** | YAML import and export, trace playback, FIFO, strict priority and DRR adapters, randomized repetitions and versioned run manifests. | One local command produces a matched single-router comparison. Another run can reuse the exported definition, and saved measurements reproduce the report. |
| **M4 · Experiment service** | A Spring Boot REST API, PostgreSQL persistence and one worker using the M3 runner. The API supports submission, status, cancellation and result retrieval. | A client submits a batch without launching the engine manually. After a service restart, completed results and pending work remain visible. |
| **M5 · Distributed execution** | Multiple schedulers and workers, expiring leases, heartbeats, conditional result acceptance and a host-wide concurrency limit. | A worker loses contact, another completes the trial and the first returns late. The report counts the trial once. Retrying a lost response returns the original receipt. |
| **M6 · Gateway coordination** | C++ gateway agents, a controller, versioned gRPC grants and all three reference allocation policies. | Matched trials show the effect of a demand shift. A controller outage triggers fallback and a delayed grant cannot overwrite a newer one. |
| **M7 · Interactive viewer and public demo** | A React and D3.js viewer for local experiments and exported replays, including gateway behavior and worker recovery. | A visitor can compare two policies without installing software. Playwright checks that both plots and the summary follow the selected trial and time range. |
| **M8 · Operational validation and release** | Docker Compose, Prometheus, Grafana, automated fault tests, concurrency benchmarks, deployment and reproduction instructions. | A second developer can reproduce a comparison, diagnose a failure and see when parallel execution changes the measurements. The public demo runs independently of the laptop. |

Each milestone includes tests and documentation for the behavior it introduces. GitHub Actions runs checks that need no network administration privileges from the first applicable milestone. Isolated Linux tests stay local. M8 brings this evidence together for release.

### Proposed repository layout

One repository keeps the experiment definitions, implementations and viewer in sync. The tree shows the intended organization as the milestones mature. Directories appear when their first implementation or test needs them.

```text
UplinkLab/
├── AGENTS.md
├── PROJECT_PROPOSAL.md
├── README.md                       # Local setup, example run and public demo
├── contracts/
│   ├── schemas/                    # Versioned experiment, manifest and result formats
│   ├── proto/                      # Gateway control messages and gRPC service
│   └── examples/                   # Small, known inputs and expected outputs
├── native/                         # C++20 and CMake
│   ├── CMakeLists.txt
│   ├── apps/                       # Thin entry points for runner, worker, controller and agent
│   ├── src/
│   │   ├── network/                # Namespace lifecycle, links, tc and queue disciplines
│   │   ├── traffic/                # UDP alarms and TCP transfers
│   │   ├── measurement/            # Timing, loss, goodput and result encoding
│   │   ├── experiment/             # Profiles, trial execution and standalone batches
│   │   ├── worker/                 # Claims, heartbeats and result submission
│   │   └── allocation/             # Reference policies, controller and gateway behavior
│   └── tests/
├── backend/                        # Java 21, Spring Boot and Maven
│   ├── pom.xml
│   └── src/
│       ├── main/java/              # Experiment, scheduling and result packages
│       ├── main/resources/         # Configuration and database migrations
│       └── test/java/
├── frontend/                       # React, TypeScript, Vite and D3.js
│   ├── src/                        # Experiment editor, replay, charts and API client
│   ├── public/replays/             # Curated public demo exports
│   └── e2e/                        # Playwright browser tests
├── experiments/
│   ├── scenarios/                  # Runnable YAML definitions
│   └── profiles/                   # Synthetic profiles and measured trace references
├── tests/                          # Cross-component, Linux integration and failure tests
├── deploy/                         # Compose, Prometheus and Grafana configuration
├── docs/                           # Architecture, methodology and measured results
├── .github/workflows/              # CI and public demo deployment
└── runs/                           # Local manifests, raw logs and reports, excluded from Git
```

### Code reuse and ownership

Keep reusable behavior close to the component that owns it. When two callers need the same behavior, or a resource has a clear lifecycle, extract a small function, class or library with a focused test.

- **Share the trial runner.** The standalone command in M3 and the service worker in M4 call the same C++ trial implementation. Only the source of the trial request and the destination of its results differ.
- **Give cleanup one owner.** A network session in `native/src/network/` tracks resources created by one attempt. Normal teardown and the watchdog use the same cleanup routine. Calling it twice must be safe, and it must leave other trials untouched.
- **Use descriptive modules before creating a utility folder.** A goodput calculation belongs in `measurement/`. A shared chart time scale belongs with the frontend charts. A small component-local `utils/` folder is appropriate for generic helpers used across unrelated features. Keep policy rules and scheduling decisions in their domain modules.
- **Share definitions across languages.** Java, C++ and TypeScript use the same versioned contracts and example fixtures. For example, one fixture can specify the expected deadline misses for a sequence containing a late alarm and a lost alarm. The engine and viewer must agree on that count. Generate gRPC bindings from the same Protobuf definitions.

### Configuration-driven experiments

An engineer can create an experiment in the local UI or import a YAML definition, inspect the resolved settings and export the definition for another run. The API validates the same fields and expands the selected policies, trace windows and repetitions into individual trials. The following example illustrates the proposed format. The identifiers are placeholders.

```yaml
schema_version: 1
scenario: shared_uplink
gateways: 2
link_profile: fjordlink_sample_v1
windows: [w01, w02]
workload: alarms_and_backup_v1
queue_policy: strict_priority
allocation_policies: [fixed_caps, equal_shares, weighted_demand]
repetitions: 5
seed: 42
alarm_deadline_ms: 100
```

This definition produces 30 trials. Within each window and repetition, all three policies receive the same workload, fault schedule and capacity profile. A recorded seed determines the comparison order. The service rejects unknown profiles, incompatible policy types and invalid units before scheduling.

### Policy interfaces

Queueing and bandwidth allocation have separate interfaces because they act at different levels.

| Interface | Input and output | Responsibility of the platform |
| --- | --- | --- |
| Queue policy | A named discipline, class mapping and parameters produce a Linux queue configuration. | Apply and verify the configuration through `tc`, collect statistics and clean up the isolated network. |
| Allocation policy | A snapshot of current capacity, per-gateway demand, backlog, weights and previous grants produces proposed rate ceilings. | Validate the output, issue versioned grants, handle acknowledgments and expiry, and record the decision. |

Each policy has a stable ID, version and parameter schema. The controller owns transport and failure handling. A new allocation method can register through the same interface without changing the scheduler, gateway protocol, metrics or replay viewer. Fixed independent caps are configured once before a trial and require no live controller.

### Versioning and reproducibility

Each run retains the submitted definition and an immutable manifest with resolved defaults, trace source and checksum, exact window boundaries, policy versions and parameters, seeds, actual execution order, code revision, build versions, kernel and host settings. The manifest links to raw measurements, control events, attempt history and the version of the analysis that produced the report.

A rerun creates a new experiment linked to its source. The platform checks for changed inputs or environment versions and records any differences. Recomputing a report from saved evidence should reproduce its metrics exactly. Repeating a live TCP trial can yield different timings, so the report shows variation across repetitions.

### Replay link conditions and preserve TCP feedback

The original concept involved replaying captured packets through a custom C++ simulator. That approach fixes the sender’s historical transmission times. Under a different queueing policy, acknowledgments, loss, retransmissions and the congestion window can all change. A fixed TCP packet schedule can therefore misrepresent throughput and even change the apparent ranking of policies.

The selected design uses **Linux network emulation**. A recorded sequence of rates drives an emulated bottleneck. C++ endpoints exchange traffic over real Linux sockets. The kernel runs TCP CUBIC and reacts to the conditions created by each policy. Fixed-rate UDP traffic can follow a predetermined schedule where that assumption fits the application. The comparison keeps application demand and link conditions consistent while allowing the actual TCP packet sequence to change.

### Data and interpretation

| Source | Intended use | Limit |
| --- | --- | --- |
| [FjordLink](https://github.com/ds-kiel/FjordLink) and its [measurement paper](https://tore.tuhh.de/dspace-cris-server/api/core/bitstreams/965ce507-394e-4ff8-8ee9-a47e4d38986d/content) | Primary source of measured Starlink and 5G uplink profiles. The authors also used trace-driven emulation to compare TCP algorithms. | Throughput was sampled once per second in 30-second measurement windows separated by 15-second gaps. Measured throughput is a proxy for a rate limit. It does not reveal instantaneous spare capacity. |
| [UNSW-IoTraffic](https://iotanalytics.unsw.edu.au/unsw-iotraffic.html) | Optional source of device packet sizes and timing patterns | Consumer IoT traffic comes from a separate testbed. It cannot establish industrial alarm behavior. |
| [Cellular Traces](https://github.com/Soheil-ab/Cellular-Traces-2018) and [MAWI](https://mawi.wide.ad.jp/mawi/) | Additional cellular conditions or traffic patterns for later stress tests | Neither provides a matched record of this site's workload and available uplink capacity. |

The proposed evaluation uses intact measurement windows and a documented synthetic workload. Gaps stay explicit. A fixed baseline delay isolates the effect of rate changes and avoids adding measured queueing delay twice. Delay and jitter can vary in separate sensitivity tests. Each result describes a controlled scenario, with no guarantee of historical or future performance at a real site.

## Layer 1 · Reliable distributed experiment orchestration

### Why the platform needs coordination

An engineer might compare three queueing policies over 20 measured windows with five repetitions each. That produces 300 trials before examining gateway allocation. A worker can crash halfway through a run, or the scheduler can commit a result just before its response disappears. Retrying the whole batch wastes time. Counting both attempts would give some conditions extra weight in the comparison.

```text
Local React application
         |  REST: submit and inspect experiments
         v
Spring Boot API / scheduler A and B <----> PostgreSQL
         ^                                 trials, attempts, leases,
         |  claim, heartbeat, submit       accepted results and events
         +---------------------------+
         |                           |
   C++20 worker 1              C++20 worker 2
   isolated trial X            isolated trial Y
   all X gateways              all Y gateways
```

### Ownership and result acceptance

Two Java 21 Spring Boot instances share a PostgreSQL work queue. Workers initiate requests and can retry through either instance. The service holds no exclusive ownership information in process memory.

1. **Submit.** A request key identifies a batch so a client retry can recover the original experiment ID. A trial records the link window, topology, workload seed, policy, fault schedule and repetition. Retries keep that trial ID and receive a new attempt number.
2. **Claim.** When a host slot is available, a worker requests a trial. A short transaction locks an eligible row with `FOR UPDATE SKIP LOCKED`, increments its attempt number, records the owner and sets a lease deadline using database time. The transaction ends before emulation starts.
3. **Run and renew.** The worker creates isolated network namespaces. Heartbeats renew only the current, unexpired attempt. An independent local watchdog stops abandoned traffic generators, releases the host slot and removes experiment interfaces after a deadline. The worker management path stays outside the emulated network.
4. **Commit.** A transaction checks the trial state, worker, attempt number and lease, stores the result under a unique trial ID and marks the trial complete. A retry of the same accepted attempt with equivalent JSON evidence returns its receipt. A conflicting payload or a superseded attempt cannot replace the accepted result. Reports read only accepted results.
5. **Recover.** Expired work becomes eligible for reassignment. Bounded retries and backoff keep a broken scenario from consuming the queue indefinitely. Exhausted trials are reported as execution failures, separate from measured QoS violations.

The guarantee is **at most one accepted result per trial**. Execution can repeat. PostgreSQL remains a shared dependency. If it is unavailable, new claims and commits pause until ownership can be checked again.

### Failure experiments

| Injected event | Observable outcome |
| --- | --- |
| Worker A loses its management connection while still running. Its lease expires and B takes over. A returns late. | The incident timeline shows both attempts, the rejected stale submission and one accepted trial. The report records any overlap in host resource use. |
| A result commits but the response is lost. | The worker retries. The receipt, result count and aggregate metrics stay unchanged. |
| One scheduler stops during a claim, or two schedulers compete for the same trial. | The surviving instance continues from durable state. No two attempts hold a valid lease for that trial at the same time. Recovery time is measured. |

### Parallelism, backpressure and measurement quality

Several workers on the laptop share four WSL logical processors. Network namespaces isolate traffic but still compete for CPU time. A delayed sender or rate update can make a policy appear worse. A host-wide concurrency limit bounds active trials across all local workers. Excess trials stay queued.

The performance study compares matched batches at one, two and three concurrent trials, with repeated runs and varied order. It records completed trials per minute, scheduling jitter, alarm deadline misses, TCP goodput and changes in policy ranking. Variation across repeated serial runs provides a reference for judging distortion. The preferred limit is the highest concurrency that preserves measurement quality under a documented tolerance. A second physical host would be required to substantiate multi-host scaling claims.

## Layer 2 · Coordinated bandwidth allocation inside a trial

### Why independent limits can waste capacity

Suppose two gateways share a 12 Mbit/s uplink. An equal split gives each gateway 6 Mbit/s. When A needs only 2 Mbit/s and B has at least 10 Mbit/s of demand, the static limits leave 4 Mbit/s unused. A coordinator could instead grant A 2 and B 10 Mbit/s. If A becomes busy again, B must return its borrowed share. If both gateways independently assume they can use all 12 Mbit/s, their combined traffic can build a queue inside the provider network.

This arithmetic illustrates the decision. Actual TCP goodput depends on protocol overhead, feedback and timing. Coordination earns its place only if it improves on simpler controls under the same workload.

```text
One trial owned by one C++ worker

             Trial-local bandwidth controller
            /                                \
  demand, grants, ACKs             demand, grants, ACKs
          /                                    \
  Gateway A agent                        Gateway B agent
  UDP + TCP -> local shaper              UDP + TCP -> local shaper
                         \                /
                          Shared provider link
                          trace-driven limit
                                  |
                               Receiver
```

### Control messages and packet handling

Each gateway has its own C++ agent, local queue and Linux traffic shaper. A separate C++ controller process receives demand reports and returns grants. The worker assigns a new generation number each time it restarts the controller within a trial. A dedicated control path allows a report to be delayed or a gateway to disconnect while its application traffic continues. The experiment scheduler has no role in assigning rates.

The proposed gateway protocol uses a **bidirectional gRPC stream with Protobuf messages**. Gateways send periodic demand reports and acknowledge applied limits. The controller can push a revised allocation between reports. Ordinary HTTP requests remain sufficient for the less frequent trial claims and result submissions in Layer 1.

| Message | Information and purpose |
| --- | --- |
| Demand report | Trial and gateway IDs, sequence number, sample interval, offered traffic, backlog, delivered rate and last applied grant. Backlog helps distinguish an idle sender from one constrained by its existing cap. |
| Rate grant | Trial ID, controller generation, allocation version, gateway ID, rate ceiling and expiry. Versions order updates. Expiry bounds the life of a borrowed share. |
| Applied acknowledgment | Grant identity, effective ceiling, application time and any shaping error. An acknowledgment follows successful enforcement. |

Virtual Ethernet pairs connect each sender and gateway to a shared provider router and receiver in isolated Linux namespaces. The C++ endpoints use concurrent UDP and TCP sockets. The harness varies the provider bottleneck from the trace, while the controller can change only gateway limits. A separate link models propagation delay with NetEm. Privileged network operations are confined to experiment interfaces.

Linux `tc` enforces a rate ceiling with HTB. In the single-router study, a FIFO queue serves packets in arrival order, strict priority serves queued alarms first, and DRR assigns each class a configurable byte allowance per round. Traffic filters classify the two flows by protocol and destination port. The multi-gateway study fixes the same local discipline at every gateway so differences in allocation remain visible.

### Phase 1 allocation baselines

For adaptive baselines, the harness supplies the **current modeled capacity** without future samples. The experiment tests how a known budget is divided. It does not establish how accurately an operator could infer spare capacity on a live satellite link. [Google's BwE](https://research.google/pubs/bwe-flexible-hierarchical-bandwidth-allocation-for-wan-distributed-computing-2/) informed the use of demand and priority in the comparison.

Phase 1 implements three reference policies using established techniques. Their purpose is to validate the platform and separate the effects of tracking capacity and responding to demand.

| Baseline ID | Behavior | Question answered |
| --- | --- | --- |
| `fixed_caps` | Each gateway keeps a preset rate limit throughout the trial. | How well does a deployment without runtime coordination perform? |
| `equal_shares` | The controller divides current capacity evenly among gateways. | How much does adapting to the link alone help? |
| `weighted_demand` | The controller distributes unused bandwidth to backlogged gateways according to their weights. | Can sharing idle capacity improve useful throughput while preserving each gateway's alarm target? |

The weighted reference policy reserves a configured minimum for each gateway, then divides the remaining budget among backlogged gateways in proportion to their weights. A gateway that reaches its estimated demand releases unused excess to the remaining participants. If the minima exceed capacity, the controller scales them proportionally and flags the shortfall. Both adaptive baselines must keep the sum of proposed ceilings within the current budget. The local queueing policy determines which packets use each gateway's share.

The traffic schedule, local queue discipline, link trace and provider queue stay fixed across each comparison. A workload shift from one busy gateway to two tests whether the controller can reclaim borrowed capacity.

### Failure behavior and limits

These tests apply to policies that exchange live grants. A planned budget can be valid while the **installed** limits temporarily exceed it. The controller issues reductions before increases and waits for confirmation or expiry of the old grant before reassigning capacity. While an update is unconfirmed, it reserves the larger of the previous and requested limits. It accounts for a disconnected gateway's possible fallback share. A sudden link drop can still make previously valid grants too large.

| Injected event | Expected behavior and measurement |
| --- | --- |
| A delayed grant arrives after a newer one. | The agent rejects an older generation or version, a grant for another trial or an expired grant. Reconnecting agents report their installed state. |
| Reports stop or the controller goes offline. | Stale demand cannot justify new borrowing. Each agent falls back on expiry to a preconfigured conservative cap. The experiment records time in fallback and any capacity shortfall. |
| The controller restarts or capacity drops sharply. | A new generation reconciles installed limits before allowing fresh borrowing. Record peak excess, time above budget, unused capacity and time to settle. |

For the single-host experiment, grants use the shared monotonic clock. Fallback caps are based on a declared lower bound for the scenario. Without a positive lower bound, a nonzero fallback cannot guarantee compliance. The report distinguishes the sum of installed ceilings from actual traffic arriving at the bottleneck and from delivered goodput. A pause in a gateway agent can delay local fallback, so the experiment records when the rate actually changed.

## Operations and deployment

Docker Compose groups the Spring Boot instances, PostgreSQL, Prometheus and Grafana for local use. Native C++ workers run inside Ubuntu under WSL2 so the experiment harness can create namespaces and configure Linux queues without giving the web application administrative access. A run manifest captures the input profile, seed, versions, timing settings and host configuration.

Prometheus collects queue depth, age of the oldest pending trial, available worker slots, lease expirations, rejected results and recovery times. A Grafana dashboard relates these signals to CPU pressure and scheduling jitter. Structured logs carry trial and attempt IDs for individual investigations. This separates the question **“Why did the run stall?”** from the network question **“Why did the alarm arrive late?”** The public D3.js viewer answers the latter using exported measurements.

GitHub Actions runs Java and C++ tests for ownership, message ordering and allocation invariants alongside frontend checks. Privileged Linux experiments run in the isolated local environment. The repository can publish their measured results and reproduction details without exposing a worker or router to the internet.

## Interactive experiment visualization and live demo

The presentation follows the paired replay design of my [PushT demo](https://qihangfeng.github.io/efficient-robotic-pushing-with-diffusion-policy/). Each comparison holds the link profile and workload constant so that a visitor can isolate the effect of changing one policy.

The opening view shows a featured capacity drop with FIFO and one alternative side by side. A shared time cursor links the configured uplink rate, alarm delivery delay and TCP goodput. The visitor can play, pause, scrub through the event and switch policies. Missed deadlines and lost alarms have distinct markers. A plain-language summary explains the trade-off in delivered alarms and backup throughput. A second example shows where a policy falls short, based on the measured trials.

Two further replays make the distributed behavior visible. In the **gateway view**, a visitor watches demand shift from A to B, compares assigned limits with measured rates and sees when a disconnected agent enters fallback. In the **recovery view**, a separate event timeline shows a worker losing its lease, another worker taking over and a late result being rejected. The displayed trial count stays at one. Both views identify injected faults and use recorded events.

The proposed frontend uses **React, TypeScript, Vite and D3.js**. React keeps the selected trials, playback position and deadline in sync. D3.js maps timestamps to a common axis and draws the measured series. A visitor can drag across a capacity drop to zoom both trials to the same interval and compare missed alarms and delivered backup bytes within that interval. A small network diagram identifies the shared bottleneck. Visible gaps distinguish missing observations from zero traffic.

Both modes consume the same versioned result format, including trial IDs, units, timestamps, missing observations and configuration metadata.

| Mode | What the visitor can do |
| --- | --- |
| Public live demo | Explore recorded Linux experiments and change the alarm deadline to recalculate the share delivered on time in the browser. The page labels recorded data and distinguishes recalculation from running a new experiment. It works while the laptop is offline. |
| Local application | Create, import or export an experiment definition, submit it through the REST API, follow worker progress and open the completed trial in the same viewer. |

GitHub Actions runs TypeScript checks, tests the metric calculations against known fixtures and builds the public viewer for GitHub Pages. A Playwright smoke test checks that changing the selected trial updates both plots and the summary. The public build contains only approved experiment exports and source attribution. The privileged Linux operations stay local.

## Evaluation and intended outputs

The report pairs a policy comparison table with a timeline of rate changes, alarm delays and TCP goodput. Each accepted trial links to its manifest and attempt history. A trial compromised by host contention or an incomplete recording is flagged and excluded from policy selection with a recorded reason. Operational incidents appear separately from measured policy violations.

| Question | Evidence |
| --- | --- |
| Did alarms arrive on time? | Fraction of all generated messages delivered before the deadline, loss rate and P99 one-way delay among delivered messages. Sender and receiver share the host's monotonic clock. |
| What did prioritization cost? | TCP application bytes received per second, excluding retransmitted bytes, compared with FIFO over the same window. |
| Was capacity shared effectively? | Per-gateway alarm delivery and goodput, unused capacity when another gateway has backlog, and throughput changes relative to both fixed caps and adaptive equal shares. |
| Did coordination remain safe during a fault? | Time to reclaim bandwidth, time in fallback, peak and duration of aggregate overshoot, and rejected stale grants. |
| Does the recommendation generalize? | Select settings on earlier windows and evaluate on later windows. Check source IDs and time ranges for overlap, including duplicate or derived windows. Report the worst window, sample counts and variation across repetitions. |
| Can the platform be trusted? | Compare configured and observed conditions, test recovery after a worker exits and compare sequential with concurrent runs for timing distortion. Repeat a matched trial with minimal and full instrumentation to quantify measurement overhead. |

The recommendation applies only to the tested configurations. An injected controller outage is a valid test condition. A failed experiment, a missed service target and insufficient data are distinct outcomes. The portfolio deliverables include the public interactive demo, a reproducible local application, source code and tests, an architecture diagram, a measured comparison report and an explanation of a case where a policy failed.

## Feasibility and completed work

The laptop was inspected and a temporary network test ran successfully. These observations establish component feasibility. They do not constitute an end-to-end benchmark of the proposed platform.

| Area | Verified during the feasibility check |
| --- | --- |
| Host | Windows 11, Intel Core i5-9300H, 4 cores and 8 threads, approximately 16 GB RAM and 223 GiB free on drive E |
| Linux environment | Ubuntu 26.04 LTS under WSL2, kernel 6.6.114.1, 4 logical processors and approximately 10 GB RAM allocated |
| C++ | GCC 15.2 compiled and ran a C++20 test with four concurrent threads, each opening a socket |
| Network isolation | Two temporary network namespaces exchanged traffic over a virtual Ethernet pair. The test left no experiment interfaces on the default WSL network. |
| Queue support | Linux accepted pfifo, PRIO, DRR, FQ-CoDel and TBF configurations. Two DRR classes and an IPv4 filter were created. Relative performance under competing loads remains unmeasured. |
| Delay | With 20 ms of injected delay in one direction and 1 ms of configured jitter, three pings averaged 19.997 ms round trip. |
| Dynamic shaping | A Python socket probe transferred two successive 1 MB blocks over one TCP CUBIC connection. Changing HTB from 12 to 4 Mbit/s yielded 8.65 and 3.80 Mbit/s of application goodput. These short transfers demonstrate a response to the rate change, with no claim of steady-state accuracy. |

The inspection found Java 8 on Windows and no JDK in Ubuntu. The proposed development stack uses JDK 21, Maven, CMake and PostgreSQL. These tools and the optional iperf3 utility were absent from the Ubuntu command path. Docker Desktop was installed with its engine stopped. The checks did not install software or change persistent network settings.

The public datasets and related tools were reviewed through their documentation. The feasibility probe used a single TCP connection and two namespaces. The Java service, integrated C++ workers, multi-gateway protocol, observability stack, dataset ingestion and public viewer are proposed components. Scheduler failover, controller outages and comparative QoS outcomes have yet to be tested. No policy has been selected as a winner.

## Phase 1 completion criteria

The project uses AI-assisted development with no fixed time limit. Phase 1 is complete when the platform meets the criteria below using the reference policies. Either a positive or a negative experimental result is useful. Both experiment families keep one shared bottleneck and two traffic classes. The single-router study varies queueing policy. The multi-gateway study varies allocation policy. Platform failure tests run separately from network policy comparisons so that recovery overhead does not bias their rankings.

| Outcome | Evidence of completion |
| --- | --- |
| A recruiter can explain the trade-off | A public link opens a matched comparison. Selecting a time interval updates both charts and the associated metrics without local setup. |
| An engineer can reproduce a comparison | Exporting and reimporting a definition yields the same resolved trial matrix with identical input versions. A rerun preserves the original evidence and records environment differences. |
| Policies are interchangeable | The same workload runs under all three queue disciplines in the single-router study and all three allocation baselines in the gateway study. Changing the policy requires only a configuration change. |
| An engineer can verify the results | The exported trial metadata identifies the workload, link window and configuration. The viewer and the local report agree on deadline misses and delivered bytes for the same interval. |
| The system can recover from a failed worker | A recorded fault-injection test shows reassignment and a single accepted result, even if a previous attempt reports late. |
| Gateway coordination has a measurable benefit or a documented limit | A matched comparison shows which workloads benefit from sharing idle capacity and how the controller and agents behave under stale information, loss of contact and recovery. |
| A reviewer can diagnose an incident | A dashboard and event history distinguish worker failure, host contention and a measured network policy violation. |
| The performance claims have a clear limit | Repeated trials quantify variability and show whether parallel execution on the laptop distorts latency or throughput enough to change the recommendation. |

The design retains PostgreSQL as the single durable queue. A separate message broker, a custom consensus protocol and Kubernetes would need an independently demonstrated requirement. Production router changes, a custom TCP stack, a general-purpose simulator and paid cloud infrastructure remain outside the scope. The central success criterion is a repeatable comparison that lets a visitor see **which policy worked, under what conditions and at what cost** directly in the browser.

## Phase 2 · Our own bandwidth allocation algorithm

After Phase 1, a reproducible baseline failure can motivate an original design. For example, delayed demand reports might lead the weighted policy to grant bandwidth to a gateway just as its backlog clears. The report would first need to show that the allocation decision caused the problem, ruling out a late worker, an enforcement delay or host contention.

The candidate algorithm would use the existing allocation interface and receive the same observations as the adaptive baselines. Before tuning it, we would define the target improvement and an acceptable cost in alarm delivery, useful throughput or time above budget. Evaluation would use matched workloads, fault schedules and repetitions on held-out windows, with all three baselines included. The report would show regressions and inconclusive cases alongside improvements.

The specific algorithm remains open. If the existing policies meet the measured needs, the platform and public demo stand on their own.
