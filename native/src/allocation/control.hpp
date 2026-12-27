#pragma once
#include <chrono>
#include <cstdint>

namespace uplink {
inline constexpr int fallback_kbit = 1000;
inline constexpr int64_t lifetime_us = 500000;

inline int64_t monotonic_us() {
    using namespace std::chrono;
    return duration_cast<microseconds>(steady_clock::now().time_since_epoch()).count();
}
} // namespace uplink
