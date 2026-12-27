#pragma once

#include <cstddef>
#include <cstdint>
#include <optional>
#include <vector>

namespace uplink {
struct Alarm {
    int64_t sent_us{};
    std::optional<int64_t> received_us;
};

struct AlarmMetrics {
    size_t delivered{};
    size_t on_time{};
    std::optional<int64_t> p99_us;
    std::optional<double> jitter_us;
};

inline constexpr int64_t deadline_us = 100'000;
AlarmMetrics summarize(const std::vector<Alarm>& alarms);
} // namespace uplink
