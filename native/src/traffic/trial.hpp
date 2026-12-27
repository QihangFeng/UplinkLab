#pragma once

#include "experiment/profile.hpp"
#include "measurement/alarms.hpp"

namespace uplink {
inline constexpr int alarm_interval_ms = 20;
struct Observations {
    std::vector<Alarm> alarms;
    std::vector<uint64_t> tcp_bytes_per_second;
};

Observations run_traffic(const Profile& profile, Session& network);
} // namespace uplink
