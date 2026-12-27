#include "experiment/profile.hpp"

#include <charconv>
#include <iostream>
#include <stdexcept>
#include <string_view>
#include <thread>

namespace uplink {
Profile parse_profile(int argc, char** argv) {
    Profile p;
    for (int i = 1; i < argc; i += 2) {
        const std::string_view key(argv[i]);
        if (i + 1 == argc) throw std::invalid_argument("missing value for " + std::string(key));
        std::string_view value(argv[i + 1]);
        auto number = [&](std::string_view token, int low, int high) {
            int n = 0;
            auto [end, ec] = std::from_chars(token.begin(), token.end(), n);
            if (ec != std::errc{} || end != token.end() || n < low || n > high)
                throw std::invalid_argument(std::string(key) + " expects an integer in [" +
                                            std::to_string(low) + ", " + std::to_string(high) + "]");
            return n;
        };
        if (key == "--seconds") p.stage = Seconds(number(value, 1, 60));
        else if (key == "--delay-ms") p.link.delay_ms = number(value, 0, 500);
        else if (key == "--jitter-ms") p.link.jitter_ms = number(value, 0, 500);
        else if (key == "--loss-pct") p.link.loss_percent = number(value, 0, 100);
        else if (key == "--deadline-ms") p.deadline_ms = number(value, 1, 1000);
        else if (key == "--rates-kbit") {
            p.rates_kbit.clear();
            for (;;) {
                auto comma = value.find(',');
                p.rates_kbit.push_back(number(value.substr(0, comma), 1, 1'000'000));
                if (p.rates_kbit.size() > 300)
                    throw std::invalid_argument("at most 300 rates per window");
                if (comma == std::string_view::npos) break;
                value.remove_prefix(comma + 1);
            }
        } else if (key == "--queue") {
            if (value == "fifo") p.link.queue = Queue::fifo;
            else if (value == "prio") p.link.queue = Queue::priority;
            else if (value == "drr") p.link.queue = Queue::drr;
            else throw std::invalid_argument("--queue expects fifo, prio or drr");
        } else throw std::invalid_argument("unknown option: " + std::string(key));
    }
    if (p.duration() > Seconds(1800)) throw std::invalid_argument("window exceeds 1800 s");
    if (p.link.jitter_ms > p.link.delay_ms)
        throw std::invalid_argument("jitter must not exceed delay");
    return p;
}

void replay(const Profile& profile, Session& session, Clock::time_point start,
            std::atomic<int>* current) {
    auto elapsed = [start] {
        return std::chrono::duration_cast<std::chrono::microseconds>(Clock::now() - start).count();
    };
    // The first rate is already installed when the application starts.
    for (size_t i = 1; i < profile.rates_kbit.size(); ++i) {
        auto offset = static_cast<int>(i) * profile.stage;
        std::this_thread::sleep_until(start + offset);
        auto requested = elapsed();
        session.set_rate(profile.rates_kbit[i]);
        if (current) *current = profile.rates_kbit[i];
        auto applied = elapsed();
        std::cerr << "rate_mbit=" << profile.rates_kbit[i] / 1000.0 << " scheduled_s=" << offset.count()
                  << " requested_us=" << requested << " applied_us=" << applied << '\n';
    }
    std::this_thread::sleep_until(start + profile.duration());
}
} // namespace uplink
