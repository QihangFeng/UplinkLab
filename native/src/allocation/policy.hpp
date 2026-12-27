#pragma once

#include <algorithm>
#include <array>
#include <cstdint>
#include <stdexcept>

namespace uplink {
using Pair = std::array<int, 2>;

struct Plan {
    Pair rates;
    bool shortfall;
};

// Weighted max-min sharing above the minimum. A demand-limited participant
// returns its unused excess to the other gateway.
inline Plan weighted(int budget, Pair demand, Pair minimum, Pair weights) {
    if (budget < 0 || minimum[0] < 0 || minimum[1] < 0 || weights[0] <= 0 || weights[1] <= 0)
        throw std::invalid_argument("invalid allocation inputs");
    auto total = int64_t(minimum[0]) + minimum[1];
    if (total > budget) {
        int first = int(int64_t(budget) * minimum[0] / total);
        return {{first, budget - first}, true};
    }
    int extra = budget - total;
    int first = int(int64_t(extra) * weights[0] / (int64_t(weights[0]) + weights[1]));
    Pair need{std::max(0, demand[0] - minimum[0]), std::max(0, demand[1] - minimum[1])};
    int a = std::min(need[0], first);
    int b = std::min(need[1], extra - a);
    a = std::min(need[0], extra - b);
    return {{minimum[0] + a, minimum[1] + b}, false};
}

inline bool newer(uint64_t generation, uint64_t version, uint64_t incoming_generation,
                  uint64_t incoming_version, int64_t now, int64_t expiry) {
    return now < expiry && (incoming_generation > generation ||
        (incoming_generation == generation && incoming_version > version));
}
} // namespace uplink
