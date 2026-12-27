#include "traffic/trial.hpp"

#include <iostream>
#include <numeric>

using namespace uplink;

namespace {
template<typename T>
void optional_number(const std::optional<T>& value) {
    if (value) std::cout << *value;
    else std::cout << "null";
}

void report(const Profile& p, const Observations& samples) {
    const auto deadline_us = p.deadline_ms * 1000;
    const auto metrics = summarize(samples.alarms, deadline_us);
    const auto& bytes = samples.tcp_bytes_per_second;
    const auto total = std::accumulate(bytes.begin(), bytes.end(), uint64_t{});
    const auto queue = p.link.queue == Queue::fifo ? "fifo" :
                       p.link.queue == Queue::priority ? "prio" : "drr";

    std::cout << "{\n  \"schema_version\": 1,"
              << "\n  \"queue\": \"" << queue << "\","
              << "\n  \"stage_seconds\": " << p.stage.count()
              << ", \"delay_ms\": " << p.link.delay_ms
              << ", \"jitter_ms\": " << p.link.jitter_ms
              << ", \"loss_pct\": " << p.link.loss_percent
              << ",\n  \"rates_mbit_s\": [";
    for (size_t i = 0; i < p.rates_kbit.size(); ++i)
        std::cout << (i ? ", " : "") << p.rates_kbit[i] / 1000.0;
    std::cout << "],\n  \"tcp_bytes_per_second\": [";
    for (size_t i = 0; i < bytes.size(); ++i)
        std::cout << (i ? ", " : "") << bytes[i];
    std::cout << "],\n  \"tcp_goodput_mbit_s\": " << total * 8e-6 / bytes.size()
              << ",\n  \"alarm_interval_ms\": " << alarm_interval_ms
              << ", \"deadline_us\": " << deadline_us
              << ",\n  \"sent\": " << samples.alarms.size()
              << ", \"delivered\": " << metrics.delivered
              << ", \"lost\": " << samples.alarms.size() - metrics.delivered
              << ", \"on_time\": " << metrics.on_time
              << ",\n  \"p99_delay_us\": ";
    optional_number(metrics.p99_us);
    std::cout << ", \"mean_abs_delay_change_us\": ";
    optional_number(metrics.jitter_us);
    std::cout << ",\n  \"alarms\": [";
    for (size_t seq = 0; seq < samples.alarms.size(); ++seq) {
        auto& alarm = samples.alarms[seq];
        std::cout << (seq ? ",\n" : "\n") << "    {\"seq\": " << seq
                  << ", \"sent_us\": " << alarm.sent_us << ", \"received_us\": ";
        optional_number(alarm.received_us);
        std::cout << "}";
    }
    // run_traffic leaves the main thread in the router namespace. Capture the
    // installed disciplines and counters before the session is torn down.
    std::cout << "\n  ],\n  \"qdiscs\": " << std::flush;
    run_command({"tc", "-j", "-s", "qdisc", "show", "dev", "wan"});
    std::cout << "}\n";
}
} // namespace

int main(int argc, char** argv) try {
    const auto profile = parse_profile(argc, argv);
    Session network(profile.link, profile.rates_kbit.front());
    report(profile, run_traffic(profile, network));
} catch (const std::exception& e) {
    std::cerr << "uplink-trial: " << e.what() << '\n';
    return 1;
}
