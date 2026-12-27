#pragma once

#include "experiment/profile.hpp"
#include "measurement/alarms.hpp"
#include <atomic>

namespace uplink {
inline constexpr int alarm_interval_ms = 20;
struct Observations {
    std::vector<Alarm> alarms;
    std::vector<uint64_t> tcp_bytes_per_second;
};

struct FlowState {
    std::atomic<uint64_t> delivered{0};
    std::atomic<int> backlog{0};
    std::atomic<int> demand_kbit{0};
};

Observations run_gateway(const Profile& profile, Session& network, int gateway,
                         Clock::time_point start, FlowState& state);
Observations run_traffic(const Profile& profile, Session& network);
} // namespace uplink
