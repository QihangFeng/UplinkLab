#include "allocation/control.hpp"
#include "allocation/policy.hpp"
#include "gateway.grpc.pb.h"

#include <grpcpp/grpcpp.h>
#include <csignal>
#include <mutex>
#include <iostream>
#include <sys/prctl.h>
#include <unistd.h>

using namespace uplink;
using namespace uplink::control;

namespace {
struct Peer {
    int demand = fallback_kbit;
    int reserved = fallback_kbit;
    int64_t expiry = 0;
    uint64_t sequence = 0;
    uint64_t issued = 0;
};

class Service final : public Controller::Service {
    std::mutex mutex;
    Peer peers[2];
    std::string trial;
    uint64_t generation;
    bool weighted_policy;

    Grant decide(const Report& r) {
        std::lock_guard guard(mutex);
        const auto now = monotonic_us();
        auto& self = peers[r.gateway()];
        auto& other = peers[1 - r.gateway()];
        if (r.sequence() <= self.sequence || now - r.sampled_us() >= lifetime_us) return {};
        self.sequence = r.sequence();
        self.demand = r.demand_kbit();
        // A reduction frees capacity only when the gateway confirms it.
        if (r.generation() == generation && r.version() == self.issued)
            self.reserved = r.installed_kbit();
        else
            self.reserved = std::max(self.reserved, r.installed_kbit());
        self.expiry = std::max(self.expiry, r.expires_us());
        if (now >= other.expiry) {
            other.reserved = fallback_kbit;
            other.demand = fallback_kbit;
        }
        const int capacity = r.capacity_kbit();
        const Pair floor{fallback_kbit, fallback_kbit};
        Plan plan = weighted_policy
            ? weighted(capacity, {peers[0].demand, peers[1].demand}, floor, {1, 2})
            : Plan{{capacity / 2, capacity / 2}, false};
        // On a new generation, reconcile both installed limits before lending.
        int rate = other.sequence ? plan.rates[r.gateway()] : fallback_kbit;
        rate = std::min(rate, std::max(fallback_kbit, capacity - other.reserved));
        self.reserved = std::max(self.reserved, rate);
        self.expiry = now + lifetime_us;
        Grant grant;
        grant.set_trial(trial);
        grant.set_generation(generation);
        grant.set_version(++self.issued);
        grant.set_gateway(r.gateway());
        grant.set_rate_kbit(rate);
        grant.set_shortfall(plan.shortfall);
        grant.set_expires_us(self.expiry);
        return grant;
    }

public:
    Service(std::string id, uint64_t epoch, bool demand)
        : trial(std::move(id)), generation(epoch), weighted_policy(demand) {}

    grpc::Status Coordinate(grpc::ServerContext*, grpc::ServerReaderWriter<Grant, Report>* stream) override {
        Report report;
        while (stream->Read(&report)) {
            if (report.gateway() > 1 || report.trial() != trial || !report.error().empty())
                return {grpc::StatusCode::INVALID_ARGUMENT, "invalid gateway report"};
            if (!stream->Write(decide(report))) break;
        }
        return grpc::Status::OK;
    }
};
} // namespace

int main(int argc, char** argv) {
    if (argc != 6 || prctl(PR_SET_PDEATHSIG, SIGKILL) || getppid() != std::stoi(argv[5])) return 1;
    Service service(argv[2], std::stoull(argv[3]), std::string(argv[4]) == "weighted_demand");
    grpc::ServerBuilder builder;
    builder.AddListeningPort(argv[1], grpc::InsecureServerCredentials());
    builder.RegisterService(&service);
    auto server = builder.BuildAndStart();
    if (!server) return 1;
    std::cerr << "controller_ready generation=" << argv[3] << " monotonic_us=" << monotonic_us() << '\n';
    server->Wait();
}
