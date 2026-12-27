#pragma once

#include "network/session.hpp"

#include <chrono>
#include <atomic>
#include <vector>

namespace uplink {
using Clock = std::chrono::steady_clock;
using Seconds = std::chrono::seconds;

struct Profile {
    Link link;
    Seconds stage{4};
    int deadline_ms = 100;
    std::vector<int> rates_kbit{12000, 4000, 12000};
    Seconds duration() const { return stage * static_cast<int>(rates_kbit.size()); }
};

Profile parse_profile(int argc, char** argv);
void replay(const Profile& profile, Session& session, Clock::time_point start,
            std::atomic<int>* current = nullptr);
} // namespace uplink
