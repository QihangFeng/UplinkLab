#include "allocation/control.hpp"
#include "allocation/policy.hpp"
#include "traffic/trial.hpp"
#include "gateway.grpc.pb.h"

#include <grpcpp/grpcpp.h>
#include <nlohmann/json.hpp>
#include <csignal>
#include <future>
#include <iostream>
#include <spawn.h>
#include <sys/wait.h>
#include <thread>
#include <unistd.h>

using namespace uplink;
using namespace std::chrono_literals;
using Json = nlohmann::json;

namespace {
struct ControllerProcess {
    char directory[64] = "/tmp/uplinklab-XXXXXX";
    std::string path;
    std::string address;
    int generation = 0;
    pid_t pid = -1;

    ControllerProcess() {
        if (!mkdtemp(directory)) throw std::runtime_error("mkdtemp failed");
        path = std::string(directory) + "/control.sock";
        address = "unix:" + path;
    }

    void launch(const std::string& policy) {
        std::string cmd[] = {"build/uplink-controller", address, directory,
                             std::to_string(++generation), policy, std::to_string(getpid())};
        char* args[] = {cmd[0].data(), cmd[1].data(), cmd[2].data(), cmd[3].data(),
                        cmd[4].data(), cmd[5].data(), nullptr};
        if (posix_spawn(&pid, args[0], nullptr, nullptr, args, environ))
            throw std::runtime_error("controller launch failed");
    }

    void stop() {
        if (pid > 0) {
            kill(pid, SIGKILL);
            while (waitpid(pid, nullptr, 0) < 0 && errno == EINTR) {}
            pid = -1;
        }
        unlink(path.c_str());
    }

    ~ControllerProcess() {
        stop();
        rmdir(directory);
    }
};

struct Timeline {
    Clock::time_point start;
    Clock::time_point end;
    std::atomic<int> capacity;

    int64_t relative(int64_t us) const {
        return us - std::chrono::duration_cast<std::chrono::microseconds>(start.time_since_epoch()).count();
    }
};

Json agent(int id, Session& network, const ControllerProcess& controller,
           const Timeline& time, const FlowState& flow, bool inject_delay) {
    grpc::ChannelArguments options;
    options.SetInt(GRPC_ARG_INITIAL_RECONNECT_BACKOFF_MS, 50);
    options.SetInt(GRPC_ARG_MIN_RECONNECT_BACKOFF_MS, 50);
    options.SetInt(GRPC_ARG_MAX_RECONNECT_BACKOFF_MS, 100);
    // Use a private subchannel per agent. After a broken stream, reconnect
    // when the Unix socket returns instead of inheriting the old retry delay.
    options.SetInt(GRPC_ARG_USE_LOCAL_SUBCHANNEL_POOL, 1);
    std::unique_ptr<control::Controller::Stub> stub;
    control::Report r;
    r.set_trial(controller.directory);
    r.set_gateway(id);
    r.set_installed_kbit(fallback_kbit);
    Json events = Json::array();
    auto record = [&](const char* kind) {
        events.push_back({{"kind", kind}, {"us", time.relative(monotonic_us())},
            {"generation", r.generation()}, {"version", r.version()}, {"sequence", r.sequence()},
            {"applied_us", time.relative(r.applied_us())}, {"expires_us", time.relative(r.expires_us())},
            {"demand_kbit", r.demand_kbit()}, {"capacity_kbit", r.capacity_kbit()},
            {"backlog_bytes", r.backlog_bytes()}, {"delivered_bytes", r.delivered_bytes()},
            {"installed_kbit", r.installed_kbit()}});
    };
    auto install = [&](int rate) {
        if (r.installed_kbit() != rate) network.set_gateway_rate(id, rate);
        r.set_installed_kbit(rate);
        r.set_applied_us(monotonic_us());
    };
    auto apply = [&](const control::Grant& grant) {
        if (grant.trial() != r.trial() || grant.gateway() != r.gateway() ||
            !newer(r.generation(), r.version(), grant.generation(), grant.version(),
                   monotonic_us(), grant.expires_us())) {
            record("rejected");
            events.back()["rejected_version"] = grant.version();
            events.back()["rejected_kbit"] = grant.rate_kbit();
            events.back()["rejected_expiry_us"] = time.relative(grant.expires_us());
            return false;
        }
        install(grant.rate_kbit());
        r.set_generation(grant.generation());
        r.set_version(grant.version());
        r.set_expires_us(grant.expires_us());
        record("grant");
        return true;
    };
    // Never deliberately sleep through a lease boundary, even on reconnect.
    auto pause = [&](std::chrono::microseconds interval) {
        const auto now = monotonic_us();
        const auto wake = now + wait_us(now, r.expires_us(), interval.count());
        std::this_thread::sleep_until(std::min(time.end, Clock::time_point(std::chrono::microseconds(wake))));
    };
    control::Grant previous;
    std::this_thread::sleep_until(time.start);
    while (Clock::now() < time.end) {
        if (r.expires_us() && monotonic_us() >= r.expires_us()) {
            install(fallback_kbit);
            record("fallback");
            r.set_expires_us(0);
        }
        if (access(controller.path.c_str(), F_OK)) {
            stub.reset();
            pause(25ms);
            continue;
        }
        if (!stub) {
            auto channel = grpc::CreateCustomChannel(controller.address, grpc::InsecureChannelCredentials(), options);
            stub = control::Controller::NewStub(channel);
        }
        // End a blocked stream by grant expiry, even when the server stalls.
        grpc::ClientContext context;
        auto remaining = wait_us(monotonic_us(), r.expires_us(), 350000);
        if (!remaining) continue;
        context.set_deadline(std::chrono::system_clock::now() +
                             std::chrono::microseconds(remaining));
        auto stream = stub->Coordinate(&context);
        while (Clock::now() < time.end) {
            if (r.expires_us() && monotonic_us() >= r.expires_us()) break;
            r.set_sequence(r.sequence() + 1);
            r.set_sampled_us(monotonic_us());
            r.set_capacity_kbit(time.capacity);
            r.set_demand_kbit(flow.demand_kbit);
            r.set_backlog_bytes(flow.backlog);
            r.set_delivered_bytes(flow.delivered);
            control::Grant grant;
            if (!stream->Write(r) || !stream->Read(&grant)) break;
            if (apply(grant)) {
                // Inject an old, still unexpired grant after a real reduction.
                // The duplicate takes exactly the same enforcement path.
                if (inject_delay && previous.rate_kbit() > grant.rate_kbit() &&
                    previous.expires_us() > monotonic_us()) {
                    apply(previous);
                    inject_delay = false;
                }
                previous = grant;
            }
            pause(100ms);
        }
        stream->WritesDone();
        auto status = stream->Finish();
        if (!status.ok() && status.error_code() != grpc::StatusCode::DEADLINE_EXCEEDED)
            stub.reset();
        pause(25ms);
    }
    return events;
}

Json encode(const Observations& samples, Json decisions) {
    Json alarms = Json::array();
    for (const auto& a : samples.alarms)
        alarms.push_back({{"seq", alarms.size()}, {"sent_us", a.sent_us},
                          {"received_us", a.received_us ? Json(*a.received_us) : Json(nullptr)}});
    return {{"alarms", alarms}, {"tcp_bytes_per_second", samples.tcp_bytes_per_second},
            {"decisions", decisions}};
}
} // namespace

int main(int argc, char** argv) try {
    if (argc < 3) throw std::invalid_argument("expected allocation policy and fault mode");
    const std::string policy = argv[1], fault = argv[2];
    bool adaptive = policy != "fixed_caps";
    if ((adaptive && policy != "equal_shares" && policy != "weighted_demand") ||
        (fault != "none" && fault != "restart" && fault != "restart_and_delay")) throw std::invalid_argument("invalid shared scenario");
    const auto profile = parse_profile(argc - 2, argv + 2);
    if (*std::min_element(profile.rates_kbit.begin(), profile.rates_kbit.end()) < 2 * fallback_kbit)
        throw std::invalid_argument("capacity below fallback floor");

    int initial = adaptive ? fallback_kbit : 6000;
    Session network(profile.link, profile.rates_kbit.front(), initial);
    ControllerProcess controller;
    if (adaptive) controller.launch(policy);
    const auto start = Clock::now() + 1s;
    Timeline time{start, start + profile.duration(), profile.rates_kbit.front()};
    std::cerr << "start_monotonic_us=" << -time.relative(0) << '\n';
    FlowState flows[2];
    std::future<Observations> traffic[2];
    std::future<Json> agents[2];
    for (int i : {0, 1}) {
        traffic[i] = std::async(std::launch::async, run_gateway, std::cref(profile),
                                std::ref(network), i, start, std::ref(flows[i]));
        if (adaptive) agents[i] = std::async(std::launch::async, agent, i, std::ref(network),
                                            std::cref(controller), std::cref(time), std::cref(flows[i]),
                                            fault == "restart_and_delay");
    }
    auto outage = std::async(std::launch::async, [&] {
        Json events = Json::array();
        if (adaptive && fault != "none") {
            std::this_thread::sleep_until(start + 5s);
            controller.stop();
            events.push_back({{"kind", "stopped"}, {"us", time.relative(monotonic_us())}});
            std::this_thread::sleep_until(start + 6s);
            controller.launch(policy);
            events.push_back({{"kind", "restarted"}, {"us", time.relative(monotonic_us())}});
        }
        return events;
    });
    replay(profile, network, start, &time.capacity);
    Json output = {{"schema_version", 1}, {"policy", policy}, {"fault", fault},
                   {"deadline_us", profile.deadline_ms * 1000}, {"initial_kbit", initial},
                   {"rates_kbit_s", profile.rates_kbit}, {"stage_seconds", profile.stage.count()},
                   {"controller", outage.get()}, {"gateways", Json::array()}};
    for (int i : {0, 1})
        output["gateways"].push_back(encode(traffic[i].get(), adaptive ? agents[i].get() : Json::array()));
    std::cout << output.dump() << '\n';
} catch (const std::exception& e) {
    std::cerr << "uplink-shared: " << e.what() << '\n';
    return 1;
}
