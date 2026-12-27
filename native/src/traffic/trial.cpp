#include "traffic/trial.hpp"

#include <arpa/inet.h>
#include <array>
#include <cerrno>
#include <future>
#include <netinet/tcp.h>
#include <poll.h>
#include <stdexcept>
#include <system_error>
#include <thread>
#include <unistd.h>
#include <sys/ioctl.h>

namespace uplink {
namespace {
using namespace std::chrono_literals;

int checked(int value, const char* operation) {
    if (value < 0) throw std::system_error(errno, std::generic_category(), operation);
    return value;
}

class Socket {
public:
    explicit Socket(int fd) : fd_(checked(fd, "socket")) {}
    Socket(const Socket&) = delete;
    ~Socket() { close(fd_); }
    int fd() const { return fd_; }

private:
    int fd_;
};

sockaddr_in destination(int port) {
    sockaddr_in address{};
    address.sin_family = AF_INET;
    address.sin_port = htons(port);
    address.sin_addr.s_addr = inet_addr(receiver_ip);
    return address;
}

void bind_address(int fd, const sockaddr_in& address) {
    checked(bind(fd, reinterpret_cast<const sockaddr*>(&address), sizeof(address)), "bind");
}

void connect_to(int fd, const sockaddr_in& address) {
    checked(connect(fd, reinterpret_cast<const sockaddr*>(&address), sizeof(address)), "connect");
}

int64_t elapsed_us(Clock::time_point start) {
    return std::chrono::duration_cast<std::chrono::microseconds>(Clock::now() - start).count();
}

void upload(int fd, Clock::time_point start, Clock::time_point end, FlowState* flow, bool paced) {
    std::array<char, 64 * 1024> block{};
    std::this_thread::sleep_until(start);
    auto next = start;
    while (Clock::now() < end) {
        bool light = paced && Clock::now() < start + 3s;
        if (flow) {
            int pending = 0;
            checked(ioctl(fd, TIOCOUTQ, &pending), "TCP send backlog");
            flow->backlog = pending;
            flow->demand_kbit = light ? 2200 : 1000000;
        }
        auto n = send(fd, block.data(), light ? 2500 : block.size(), MSG_DONTWAIT | MSG_NOSIGNAL);
        if (n > 0 && light) {
            next += std::chrono::microseconds(n * 4); // 2 Mbit/s of TCP payload
            std::this_thread::sleep_until(next);
        }
        if (n >= 0 || errno == EINTR) continue;
        if (errno != EAGAIN && errno != EWOULDBLOCK) checked(-1, "TCP send");
        pollfd writable{fd, POLLOUT, 0};
        if (poll(&writable, 1, 20) < 0 && errno != EINTR) checked(-1, "poll upload");
    }
}

void send_alarms(int fd, Clock::time_point start, std::vector<Alarm>& alarms) {
    for (size_t seq = 0; seq < alarms.size(); ++seq) {
        std::this_thread::sleep_until(start + std::chrono::milliseconds(seq * alarm_interval_ms));
        const uint32_t packet = htonl(static_cast<uint32_t>(seq));
        alarms[seq].sent_us = elapsed_us(start);
        checked(send(fd, &packet, sizeof(packet), 0), "send alarm");
    }
}

// Receive timestamps include application scheduling time. Match by sequence
// number so reordered packets and losses never shift the rest of the series.
void receive(int tcp, int udp, Clock::time_point start, Clock::time_point end,
             Observations& samples, FlowState* flow) {
    std::array<char, 64 * 1024> buffer;
    pollfd fds[] = {{udp, POLLIN, 0}, {tcp, POLLIN, 0}};
    const auto cutoff = end + 1s;
    while (Clock::now() < cutoff) {
        if (Clock::now() >= end) fds[1].fd = -1;
        if (poll(fds, 2, 20) < 0) {
            if (errno == EINTR) continue;
            checked(-1, "poll receiver");
        }
        if (fds[0].revents & POLLIN) {
            uint32_t value{};
            auto n = checked(recv(udp, &value, sizeof(value), MSG_TRUNC), "receive alarm");
            auto time = elapsed_us(start);
            auto seq = ntohl(value);
            if (n != sizeof(value) || seq >= samples.alarms.size())
                throw std::runtime_error("invalid alarm");
            auto& arrival = samples.alarms[seq].received_us;
            if (!arrival && Clock::now() < cutoff) arrival = time;
        }
        if (fds[1].revents & (POLLIN | POLLHUP | POLLERR)) {
            auto n = checked(recv(tcp, buffer.data(), buffer.size(), 0), "TCP receive");
            if (!n) throw std::runtime_error("upload terminated early");
            const auto second = elapsed_us(start) / 1'000'000;
            if (second >= 0 && static_cast<size_t>(second) < samples.tcp_bytes_per_second.size()) {
                samples.tcp_bytes_per_second[second] += n;
                if (flow) flow->delivered += n;
            }
        }
    }
}
} // namespace

static Observations run_flow(const Profile& profile, Session& network, int gateway,
                             Clock::time_point start, FlowState* flow) {
    const auto tcp_addr = destination(45001 + 2 * gateway);
    const auto udp_addr = destination(alarm_port + 2 * gateway);
    network.enter(Session::receiver);
    Socket listener(socket(AF_INET, SOCK_STREAM | SOCK_CLOEXEC, 0));
    Socket alarms_in(socket(AF_INET, SOCK_DGRAM | SOCK_CLOEXEC, 0));
    bind_address(listener.fd(), tcp_addr);
    bind_address(alarms_in.fd(), udp_addr);
    checked(listen(listener.fd(), 1), "listen");

    network.enter(gateway ? Session::sender_b : Session::sender);
    Socket backup(socket(AF_INET, SOCK_STREAM | SOCK_CLOEXEC, 0));
    Socket alarms_out(socket(AF_INET, SOCK_DGRAM | SOCK_CLOEXEC, 0));
    const timeval timeout{5, 0};
    checked(setsockopt(backup.fd(), SOL_SOCKET, SO_SNDTIMEO, &timeout, sizeof(timeout)), "TCP timeout");
    checked(setsockopt(backup.fd(), IPPROTO_TCP, TCP_CONGESTION, "cubic", 5), "TCP CUBIC");
    connect_to(alarms_out.fd(), udp_addr);
    connect_to(backup.fd(), tcp_addr);
    network.enter(Session::receiver);
    checked(setsockopt(listener.fd(), SOL_SOCKET, SO_RCVTIMEO, &timeout, sizeof(timeout)), "accept timeout");
    Socket sink(checked(accept4(listener.fd(), nullptr, nullptr, SOCK_CLOEXEC), "accept"));
    network.enter(Session::router);

    // Allocate before launch. Send and receive threads write disjoint members
    // of each fixed alarm slot until all measurements are joined.
    Observations samples;
    samples.alarms.resize(profile.duration().count() * 1000 / alarm_interval_ms);
    samples.tcp_bytes_per_second.resize(profile.duration().count());
    if (!flow) start = Clock::now() + 100ms;
    else if (Clock::now() >= start) throw std::runtime_error("late gateway startup");
    const auto end = start + profile.duration();
    auto reader = std::async(std::launch::async, receive, sink.fd(), alarms_in.fd(),
                             start, end, std::ref(samples), flow);
    auto alarms = std::async(std::launch::async, send_alarms, alarms_out.fd(),
                             start, std::ref(samples.alarms));
    auto writer = std::async(std::launch::async, upload, backup.fd(), start, end,
                             flow, flow && !gateway);
    if (!flow) replay(profile, network, start);
    writer.get();
    alarms.get();
    reader.get();
    return samples;
}

Observations run_traffic(const Profile& profile, Session& network) {
    return run_flow(profile, network, 0, {}, nullptr);
}

Observations run_gateway(const Profile& profile, Session& network, int gateway,
                         Clock::time_point start, FlowState& state) {
    return run_flow(profile, network, gateway, start, &state);
}
} // namespace uplink
