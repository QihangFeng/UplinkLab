#include "experiment/profile.hpp"

#include <csignal>
#include <fstream>
#include <iostream>
#include <stdexcept>
#include <sys/prctl.h>
#include <sys/wait.h>
#include <thread>
#include <unistd.h>

using namespace uplink;

namespace {
// iperf3 provides an independent receiver measurement before our own traffic
// implementation is involved. Both endpoints die if the trial process exits.
class Endpoint {
    pid_t pid_;
public:
    explicit Endpoint(const char* const args[]) {
        const pid_t owner = getpid();
        pid_ = fork();
        if (pid_ < 0) throw std::runtime_error("fork failed");
        if (pid_ == 0) {
            if (prctl(PR_SET_PDEATHSIG, SIGKILL) || getppid() != owner) _exit(125);
            execvp(args[0], const_cast<char* const*>(args));
            perror("iperf3");
            _exit(127);
        }
    }
    Endpoint(const Endpoint&) = delete;
    ~Endpoint() {
        if (pid_ > 0) {
            kill(pid_, SIGKILL);
            while (waitpid(pid_, nullptr, 0) < 0 && errno == EINTR) {}
        }
    }
    void check() {
        int status;
        while (waitpid(pid_, &status, 0) < 0) {
            if (errno != EINTR) throw std::runtime_error("waitpid failed");
        }
        pid_ = -1;
        if (!WIFEXITED(status) || WEXITSTATUS(status) != 0)
            throw std::runtime_error("iperf3 failed");
    }
};

void wait_for_server() {
    using namespace std::chrono_literals;
    const auto deadline = Clock::now() + 3s;
    do {
        // A probe connection would consume the one-shot server's test.
        std::ifstream sockets("/proc/net/tcp");
        for (std::string line; std::getline(sockets, line);)
            if (line.find(":1451 00000000:0000 0A") != std::string::npos) return; // port 5201
        std::this_thread::sleep_for(10ms);
    } while (Clock::now() < deadline);
    throw std::runtime_error("iperf3 listener did not start");
}
} // namespace

int main(int argc, char** argv) try {
    const auto profile = parse_profile(argc, argv);
    Session session(profile.link, profile.rates_kbit.front());
    alarm(profile.duration().count() + 12);

    session.enter(Session::receiver);
    const char* server_args[] = {"iperf3", "-4", "-s", "-1", "-J", nullptr};
    Endpoint server(server_args);
    wait_for_server();
    session.enter(Session::sender);
    const auto duration = std::to_string(profile.duration().count());
    const char* client_args[] = {"iperf3", "-4", "-c", receiver_ip, "-t", duration.c_str(),
                                 "--logfile", "/dev/null", nullptr};
    Endpoint client(client_args);
    session.enter(Session::router);
    std::cerr << "ready\n";
    replay(profile, session, Clock::now());
    client.check();
    server.check();
} catch (const std::exception& e) {
    std::cerr << "link-probe: " << e.what() << '\n';
    return 1;
}
