#include "network/session.hpp"

#include <cerrno>
#include <fcntl.h>
#include <sched.h>
#include <spawn.h>
#include <stdexcept>
#include <string_view>
#include <system_error>
#include <sys/wait.h>
#include <unistd.h>

namespace uplink {
namespace {
[[noreturn]] void fail(const char* operation) {
    throw std::system_error(errno, std::generic_category(), operation);
}

void ip(std::initializer_list<std::string> args) {
    std::vector<std::string> cmd{"ip"};
    cmd.insert(cmd.end(), args);
    run_command(std::move(cmd));
}

void tc(std::initializer_list<std::string> args) {
    std::vector<std::string> cmd{"tc"};
    cmd.insert(cmd.end(), args);
    run_command(std::move(cmd));
}

void interface(const std::string& dev, const std::string& addr) {
    ip({"addr", "add", addr + "/30", "dev", dev});
    ip({"link", "set", dev, "up"});
    // Avoid treating a large, offloaded TCP segment as one packet in the queue.
    run_command({"ethtool", "-K", dev, "gro", "off", "gso", "off", "tso", "off"});
}

void shape(const char* action, int kbit) {
    if (kbit <= 0) throw std::invalid_argument("rate must be positive");
    tc({"class", action, "dev", "wan", "parent", "1:", "classid", "1:1", "htb",
        "rate", std::to_string(kbit) + "kbit", "burst", "16kb", "quantum", "15000"});
}

void queues(Queue type, int port = alarm_port) {
    if (type == Queue::fifo) {
        tc({"qdisc", "add", "dev", "wan", "parent", "1:1", "handle", "2:",
            "pfifo", "limit", "100"});
        return;
    }

    if (type == Queue::priority) {
        // The default priority map references a third band. Map unclassified
        // packets to the lower band and promote only the alarm flow below.
        tc({"qdisc", "add", "dev", "wan", "parent", "1:1", "handle", "2:",
            "prio", "bands", "2", "priomap",
            "1", "1", "1", "1", "1", "1", "1", "1",
            "1", "1", "1", "1", "1", "1", "1", "1"});
    } else {
        tc({"qdisc", "add", "dev", "wan", "parent", "1:1", "handle", "2:", "drr"});
        for (auto id : {"2:1", "2:2"}) {
            tc({"class", "add", "dev", "wan", "parent", "2:", "classid", id,
                "drr", "quantum", "1500"});
        }
    }
    for (auto id : {"2:1", "2:2"}) {
        tc({"qdisc", "add", "dev", "wan", "parent", id, "pfifo", "limit", "50"});
    }
    tc({"filter", "add", "dev", "wan", "parent", "2:", "protocol", "ip", "prio", "1",
        "u32", "match", "ip", "protocol", "17", "0xff", "match", "ip", "dport",
        std::to_string(port), "0xffff", "flowid", "2:1"});
    tc({"filter", "add", "dev", "wan", "parent", "2:", "protocol", "all", "prio", "2",
        "u32", "match", "u32", "0", "0", "flowid", "2:2"});
}
} // namespace

void run_command(std::vector<std::string> args) {
    std::vector<char*> argv;
    for (auto& arg : args) argv.push_back(arg.data());
    argv.push_back(nullptr);
    pid_t pid;
    // Keep a mounted development toolchain out of latency-sensitive ip/tc calls.
    std::vector<char*> env;
    for (char** p = environ; *p; ++p)
        if (!std::string_view(*p).starts_with("LD_LIBRARY_PATH=")) env.push_back(*p);
    env.push_back(nullptr);
    int error = posix_spawnp(&pid, argv.front(), nullptr, nullptr, argv.data(), env.data());
    if (error) throw std::system_error(error, std::generic_category(), args.front());
    int status;
    while (waitpid(pid, &status, 0) == -1) {
        if (errno != EINTR) fail("waitpid");
    }
    if (!WIFEXITED(status) || WEXITSTATUS(status) != 0) {
        std::string message = "Command failed:";
        for (auto& arg : args) message += " " + arg;
        throw std::runtime_error(message);
    }
}

Session::Namespace::Namespace() {
    if (unshare(CLONE_NEWNET) < 0) fail("create isolated network (run under unshare -Ur)");
    fd = open("/proc/self/ns/net", O_RDONLY | O_CLOEXEC);
    if (fd < 0) fail("open network namespace");
}

Session::Namespace::~Namespace() { close(fd); }

void Session::enter(Node node) const {
    if (setns(nodes_[node].fd, CLONE_NEWNET) < 0) fail("enter network namespace");
}

Session::Session(const Link& link, int initial_kbit, int gateway_kbit)
    : nodes_(std::make_unique<Namespace[]>(gateway_kbit ? 6 : 3)) {
    // Never create named or persistent namespaces. Even SIGKILL releases the
    // network once the last process, namespace descriptor and socket are gone.
    enter(router);
    auto peer = [this](Node node, const char* dev) {
        ip({"link", "add", dev, "type", "veth", "peer", "name", "edge"});
        const auto target = "/proc/" + std::to_string(getpid()) + "/fd/" +
                            std::to_string(nodes_[node].fd);
        ip({"link", "set", "edge", "netns", target});
    };
    peer(gateway_kbit ? gateway_a : sender, "lan");
    if (gateway_kbit) {
        peer(gateway_b, "lan2");
        interface("lan2", "192.0.2.9");
    }
    peer(receiver, "wan");
    interface("lan", "192.0.2.1");
    interface("wan", "192.0.2.5");
    run_command({"sysctl", "-q", "-w", "net.ipv4.ip_forward=1"});
    tc({"qdisc", "add", "dev", "wan", "root", "handle", "1:", "htb", "default", "1"});
    shape("add", initial_kbit);
    queues(gateway_kbit ? Queue::fifo : link.queue);
    if (gateway_kbit) {
        ip({"route", "add", "192.0.2.12/30", "via", "192.0.2.2"});
        ip({"route", "add", "192.0.2.16/30", "via", "192.0.2.10"});
    }

    enter(receiver);
    interface("edge", receiver_ip);
    ip({"route", "add", "192.0.2.0/30", "via", "192.0.2.5"});

    if (gateway_kbit) {
        for (auto subnet : {"192.0.2.12/30", "192.0.2.16/30"})
            ip({"route", "add", subnet, "via", "192.0.2.5"});
    }
    for (int i = 0; i < (gateway_kbit ? 2 : 1); ++i) {
        auto source = i ? sender_b : sender;
        const char* address = "192.0.2.2";
        const char* via = "192.0.2.1";
        if (gateway_kbit) {
            enter(i ? gateway_b : gateway_a);
            ip({"link", "set", "edge", "name", "wan"});
            interface("wan", i ? "192.0.2.10" : "192.0.2.2");
            ip({"route", "add", "192.0.2.4/30", "via", i ? "192.0.2.9" : "192.0.2.1"});
            peer(source, "lan");
            via = i ? "192.0.2.17" : "192.0.2.13";
            address = i ? "192.0.2.18" : "192.0.2.14";
            interface("lan", via);
            run_command({"sysctl", "-q", "-w", "net.ipv4.ip_forward=1"});
            tc({"qdisc", "add", "dev", "wan", "root", "handle", "1:", "htb", "default", "1"});
            shape("add", gateway_kbit);
            queues(Queue::priority, alarm_port + 2 * i);
        }
        enter(source);
        interface("edge", address);
        ip({"route", "add", "192.0.2.4/30", "via", via});
        if (link.delay_ms || link.loss_percent) {
            tc({"qdisc", "add", "dev", "edge", "root", "netem", "delay",
                std::to_string(link.delay_ms) + "ms", std::to_string(link.jitter_ms) + "ms",
                "loss", std::to_string(link.loss_percent) + "%"});
        }
    }
    enter(router);
}

Session::~Session() = default;

void Session::set_gateway_rate(int gateway, int kbit) const {
    enter(gateway ? gateway_b : gateway_a);
    shape("change", kbit);
}

void Session::set_rate(int kbit) const {
    enter(router);
    shape("change", kbit);
}
} // namespace uplink
