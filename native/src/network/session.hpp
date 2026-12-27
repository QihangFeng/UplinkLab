#pragma once

#include <memory>
#include <string>
#include <vector>

namespace uplink {
enum class Queue { fifo, priority, drr };

struct Link {
    Queue queue = Queue::fifo;
    int delay_ms = 10;
    int jitter_ms = 0;
    int loss_percent = 0;
};

inline constexpr char receiver_ip[] = "192.0.2.6";
inline constexpr int alarm_port = 45000;

// A dedicated trial process owns the anonymous namespaces. Configure sockets
// before creating threads. Already opened sockets stay in their original netns.
class Session {
public:
    enum Node { sender, router, receiver, sender_b, gateway_a, gateway_b };
    explicit Session(const Link& link, int initial_kbit, int gateway_kbit = 0);
    ~Session();
    Session(const Session&) = delete;
    Session& operator=(const Session&) = delete;
    void enter(Node node) const;
    void set_gateway_rate(int gateway, int kbit) const;
    void set_rate(int kbit) const;

private:
    struct Namespace {
        Namespace();
        ~Namespace();
        int fd;
    };
    std::unique_ptr<Namespace[]> nodes_;
};

void run_command(std::vector<std::string> args);
} // namespace uplink
