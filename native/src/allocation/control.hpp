#pragma once
#include <algorithm>
#include <chrono>
#include <cstdint>

namespace uplink {
inline constexpr int fallback_kbit = 1000;
inline constexpr int64_t lifetime_us = 500000;

// A disconnected gateway can still have its old shaper installed. Expiry
// invalidates demand, but only an acknowledgment can release a reservation.
struct Reservation {
    int kbit = fallback_kbit;
    int64_t expiry = 0;

    void observe(int installed, bool acknowledges_latest) {
        kbit = acknowledges_latest ? installed : std::max(kbit, installed);
    }

    void issue(int rate, int64_t now) {
        kbit = std::max(kbit, rate);
        expiry = now + lifetime_us;
    }
};

inline int64_t wait_us(int64_t now, int64_t expiry, int64_t interval) {
    return expiry ? std::clamp<int64_t>(expiry - now, 0, interval) : interval;
}

inline int64_t monotonic_us() {
    using namespace std::chrono;
    return duration_cast<microseconds>(steady_clock::now().time_since_epoch()).count();
}
} // namespace uplink
