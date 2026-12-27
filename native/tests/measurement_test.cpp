#include "measurement/alarms.hpp"

#include <iostream>
#include <stdexcept>

using namespace uplink;

namespace {
void require(bool ok, const char* reason) {
    if (!ok) throw std::runtime_error(reason);
}
} // namespace

int main() try {
    const auto missing = summarize({{0, {}}, {20'000, {}}});
    require(!missing.p99_us && !missing.jitter_us && !missing.delivered && !missing.on_time,
            "missing alarms cannot have a delay or count as delivered");

    const auto single = summarize({{10'000, 110'000}});
    require(summarize({{10'000, 110'000}}, 99'000).on_time == 0, "custom deadline");
    require(single.on_time == 1 && !single.jitter_us && single.p99_us == 100'000,
            "deadline is inclusive and one observation has no jitter");

    // Sequence 3 arrives before sequence 2. Delivered delays in sending order
    // are 10, 110 and 20 ms, including the gap across the missing alarm.
    const auto mixed = summarize({{0, 10'000}, {20'000, {}}, {40'000, 150'000}, {60'000, 80'000}});
    require(mixed.delivered == 3 && mixed.on_time == 2, "late versus lost");
    require(mixed.p99_us == 110'000 && mixed.jitter_us == 95'000, "delay statistics");

    std::vector<Alarm> tail(100, Alarm{0, 500});
    tail[0].received_us = 10'000;
    require(summarize(tail).p99_us == 500, "nearest rank at 100 samples");

    try {
        summarize({{10, 5}});
        throw std::runtime_error("negative delay accepted");
    } catch (const std::invalid_argument&) {}
} catch (const std::exception& e) {
    std::cerr << e.what() << '\n';
    return 1;
}
