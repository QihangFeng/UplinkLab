#include "measurement/alarms.hpp"

#include <algorithm>
#include <cstdlib>
#include <stdexcept>

namespace uplink {
AlarmMetrics summarize(const std::vector<Alarm>& alarms, int64_t deadline_us) {
    AlarmMetrics result;
    std::vector<int64_t> delays;
    int64_t variation = 0;
    for (const auto& alarm : alarms) {
        if (!alarm.received_us) continue;
        const auto delay = *alarm.received_us - alarm.sent_us;
        if (delay < 0) throw std::invalid_argument("negative alarm delay");
        if (delay <= deadline_us) ++result.on_time;
        if (!delays.empty()) variation += std::abs(delay - delays.back());
        delays.push_back(delay);
    }
    result.delivered = delays.size();
    if (delays.size() > 1) result.jitter_us = double(variation) / (delays.size() - 1);
    if (!delays.empty()) {
        std::sort(delays.begin(), delays.end());
        result.p99_us = delays[(99 * delays.size() - 1) / 100]; // nearest rank
    }
    return result;
}
} // namespace uplink
