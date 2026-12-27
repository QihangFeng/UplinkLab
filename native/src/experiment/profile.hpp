#pragma once

#include "network/session.hpp"

#include <array>
#include <chrono>

namespace uplink {
using Clock = std::chrono::steady_clock;
using Seconds = std::chrono::seconds;

struct Profile {
    Link link;
    Seconds stage{4};
    static constexpr std::array rates{12, 4, 12};
    Seconds duration() const { return stage * static_cast<int>(rates.size()); }
};

Profile parse_profile(int argc, char** argv);
void replay(const Profile& profile, Session& session, Clock::time_point start);
} // namespace uplink
