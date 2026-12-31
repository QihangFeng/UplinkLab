# Two gateways on a shared uplink

Run from the repository root in Linux or WSL2. In addition to the base build, install pkg-config, the Protobuf compiler and development library, the gRPC C++ development library and compiler plugin, and nlohmann-json. Ubuntu package names are `pkg-config protobuf-compiler libprotobuf-dev libgrpc++-dev protobuf-compiler-grpc nlohmann-json3-dev`.

```sh
cmake -S native -B build -DCMAKE_BUILD_TYPE=Release -DUPLINK_GATEWAYS=ON
cmake --build build --parallel 4
python3 -m experiments run experiments/scenarios/shared.yaml
```

Enable `-DUPLINK_WORKER=ON` too for the [service](service.md). A service worker must have the executables for every scenario it can claim. The scheduler uses the same self-contained definitions and report checks.

## Experimental design

Two TCP senders each generate 50 UDP alarms per second. A sends 2 Mbit/s of TCP payload for three seconds, then uploads continuously. B always has work. Each sender connects through NetEm to a separate gateway with HTB shaping and local priority for its alarm port. Both gateways feed the same FIFO provider router, which sends to one receiver. The six network namespaces share the host's monotonic clock.

| Seconds | Provider limit | Event |
|---|---:|---|
| 0–3 | 12 Mbit/s | A has light demand |
| 3–4 | 12 Mbit/s | A becomes backlogged |
| 4–8 | 8 Mbit/s | The limit drops. The restart example stops the controller at 5 s and launches generation 2 at 6 s. |
| 8–12 | 12 Mbit/s | Provider capacity recovers |

The fixed baseline keeps 6 Mbit/s per gateway and runs without a controller. Equal shares divides the current provider rate in half. Weighted demand reserves 1 Mbit/s per gateway, splits excess 1:2 between A and B, and redistributes unused shares. A's light demand estimate includes 0.2 Mbit/s for overhead. A saturated sender advertises a high demand ceiling. The agents also record TCP send backlog and cumulative received bytes. This is controlled offered demand. Estimating demand on a production network would require additional work.

The two C++ agents run in worker threads. A separate controller process exchanges Protobuf reports and grants over bidirectional gRPC streams on a private Unix socket. The management path bypasses the data links. Reports carry only current modeled capacity. They acknowledge the last successfully applied generation and version. The controller reserves any unconfirmed increase. Expiry invalidates a demand report. The controller keeps the reservation until the agent acknowledges the latest grant and reports its installed limit. A disconnected agent can therefore leave some bandwidth unused. A new controller waits for both agents to report before lending. A failed shaper command fails the trial.

Grants last 500 ms. Each gateway caps polling and reconnect waits at the grant deadline, then applies a local 1 Mbit/s limit. Scheduling and Linux traffic control still take time. The report separates time spent in fallback from maximum fallback lag, measured from expiry to confirmation of the local limit. A dash means no fallback occurred. The YAML validator requires a 2 Mbit/s floor. A fast capacity drop can still temporarily oversubscribe the new budget. The offline report integrates the recorded application timestamps and rate acknowledgments. Excess measures configured ceilings, while TCP goodput measures delivered application bytes. Inspect each trial's `gateways[].decisions` for the relative application time, expiry and fallback. Subtract `start_monotonic_us` from the controller-ready timestamp in the events log to align it with the trial.

To exercise grant ordering, use `controller_fault: restart_and_delay`. Each agent retains a copy of its previous grant. After the controller reduces its share, the agent replays the higher grant through the same enforcement function while that grant is still unexpired. Check the recorded rejected version, rate and expiry. This injects a delayed duplicate at the client. It does not require the ordered gRPC transport to reorder messages.

Change `controller_fault` to `none` for a clean control. Keep the same profile and seed. Increase repetitions before comparing steady performance. The restart is an injected fault and the fixed policy has no control dependency.
