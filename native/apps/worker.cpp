#include <curl/curl.h>
#include <nlohmann/json.hpp>

#include <fcntl.h>
#include <sys/file.h>
#include <chrono>
#include <cstdio>
#include <iostream>
#include <memory>
#include <stdexcept>
#include <thread>
#include <vector>
#include <sys/prctl.h>
#include <sys/wait.h>
#include <unistd.h>

using Json = nlohmann::json;
using Clock = std::chrono::steady_clock;
using namespace std::chrono_literals;

namespace {
size_t append(char* data, size_t size, size_t count, void* output) {
    static_cast<std::string*>(output)->append(data, size * count);
    return size * count;
}

struct Response {
    long code{};
    std::string body;
};

struct Client {
    std::vector<std::string> urls;
    std::string worker;

    Response post(const std::string& path, Json body) const {
        // Never repeat an ambiguous claim. Its lease bounds the delay if the
        // server committed the claim but the worker did not get the response.
        for (size_t n = 0; n < urls.size(); ++n) {
            auto reply = send(urls[current], path, body);
            if (reply.code && reply.code < 500) return reply;
            current = (current + 1) % urls.size();
            if (path == "claim") break;
        }
        return {};
    }

    mutable size_t current = 0;

    Response send(const std::string& url, const std::string& path, Json body) const {
        body["worker"] = worker;
        auto data = body.dump();
        std::unique_ptr<CURL, decltype(&curl_easy_cleanup)> handle(curl_easy_init(), curl_easy_cleanup);
        if (!handle) throw std::runtime_error("curl init failed");
        auto h = handle.get();
        Response response;
        auto headers = curl_slist_append(nullptr, "Content-Type: application/json");
        curl_easy_setopt(h, CURLOPT_URL, (url + "/work/" + path).c_str());
        curl_easy_setopt(h, CURLOPT_HTTPHEADER, headers);
        curl_easy_setopt(h, CURLOPT_POSTFIELDS, data.c_str());
        curl_easy_setopt(h, CURLOPT_TIMEOUT_MS, 1500L);
        curl_easy_setopt(h, CURLOPT_WRITEFUNCTION, append);
        curl_easy_setopt(h, CURLOPT_WRITEDATA, &response.body);
        if (curl_easy_perform(h) == CURLE_OK)
            curl_easy_getinfo(h, CURLINFO_RESPONSE_CODE, &response.code);
        curl_slist_free_all(headers);
        return response;
    }
};

// File locks are shared by workers on this Linux host, including workers
// talking to different schedulers. They are released on exit or SIGKILL.
class Slot {
    int fd = -1;
public:
    bool acquire(int limit) {
        for (int index = 0; index < limit; ++index) {
            auto path = "/tmp/uplinklab-slot-" + std::to_string(index);
            fd = open(path.c_str(), O_CREAT | O_RDWR | O_CLOEXEC | O_NOFOLLOW, 0600);
            if (fd < 0) throw std::runtime_error("cannot open host slot");
            if (!flock(fd, LOCK_EX | LOCK_NB)) return true;
            close(fd);
            fd = -1;
        }
        return false;
    }

    void release() {
        if (fd >= 0) close(fd);
        fd = -1;
    }
    ~Slot() { release(); }
};

class Capture {
    FILE* file = std::tmpfile();
public:
    Capture() { if (!file) throw std::runtime_error("tmpfile failed"); }
    ~Capture() { std::fclose(file); }
    int fd() const { return fileno(file); }
    std::string read() {
        std::rewind(file);
        std::string result;
        char buffer[8192];
        while (auto n = std::fread(buffer, 1, sizeof(buffer), file)) result.append(buffer, n);
        return result;
    }
};

// The worker keeps its management connection outside the trial's namespaces.
class Child {
    pid_t pid;
public:
    Child(const Json& spec, Capture& output, Capture& events) {
        bool shared = spec.at("scenario") == "shared_uplink";
        std::vector<std::string> args{"unshare", "-Ur", shared ? "build/uplink-shared" : "build/uplink-trial"};
        for (const auto& arg : spec.at("args")) args.push_back(arg.get<std::string>());
        std::vector<char*> argv;
        for (auto& arg : args) argv.push_back(arg.data());
        argv.push_back(nullptr);
        auto parent = getpid();
        pid = fork();
        if (pid < 0) throw std::runtime_error("fork failed");
        if (pid == 0) {
            if (prctl(PR_SET_PDEATHSIG, SIGKILL) || getppid() != parent ||
                dup2(output.fd(), STDOUT_FILENO) < 0 || dup2(events.fd(), STDERR_FILENO) < 0)
                _exit(126);
            // This independent kernel timer survives exec and a stalled worker.
            alarm(spec.at("seconds").get<unsigned>() + 20);
            if (!shared) unsetenv("LD_LIBRARY_PATH");
            execvp(argv[0], argv.data());
            _exit(127);
        }
    }

    bool done(int& status) {
        auto result = waitpid(pid, &status, WNOHANG);
        if (result == 0 || (result < 0 && errno == EINTR)) return false;
        pid = -1;
        if (result < 0) throw std::runtime_error("waitpid failed");
        return true;
    }

    ~Child() {
        if (pid > 0) {
            kill(pid, SIGKILL);
            while (waitpid(pid, nullptr, 0) < 0 && errno == EINTR) {}
        }
    }
};

void execute(const Client& api, const Json& job) {
    auto base = job.at("id").get<std::string>() + "/";
    Json submission{{"attempt", job.at("attempt")}};
    const auto& spec = job.at("spec");
    auto interval = std::chrono::milliseconds(job.at("lease").get<int>() * 1000 / 3);
    auto next = Clock::now() + interval;
    auto timeout = Clock::now() + std::chrono::seconds(spec.at("seconds").get<int>() + 20);
    Capture output, events;
    Child child(spec, output, events);
    int status{};
    while (!child.done(status)) {
        if (Clock::now() >= timeout) throw std::runtime_error("trial timeout");
        if (Clock::now() >= next) {
            auto reply = api.post(base + "heartbeat", submission);
            if (reply.code == 409) return;
            next = Clock::now() + interval;
        }
        std::this_thread::sleep_for(50ms);
    }
    if (!WIFEXITED(status) || WEXITSTATUS(status)) {
        submission["evidence"] = events.read().substr(0, 450);
        api.post(base + "fail", submission);
        return;
    }
    submission["evidence"] = {{"raw", output.read()}, {"events", events.read()}};
    for (int i = 0; i < 3; ++i) {
        auto reply = api.post(base + "result", submission);
        if (reply.code == 200) {
            std::cout << base << reply.body << std::endl;
            return;
        }
        if (reply.code == 409) return;
        if (reply.code == 400) {
            submission["evidence"] = reply.body;
            api.post(base + "fail", submission);
            return;
        }
        std::this_thread::sleep_for(200ms);
    }
}
} // namespace

int main(int argc, char** argv) try {
    if (argc < 3) throw std::invalid_argument("usage: uplink-worker URL WORKER_ID [OTHER_URL ...]");
    int limit = std::getenv("UPLINK_SLOTS") ? std::stoi(std::getenv("UPLINK_SLOTS")) : 1;
    if (limit < 1 || limit > 64) throw std::invalid_argument("invalid slot limit");
    curl_global_init(CURL_GLOBAL_DEFAULT);
    Client api{{argv[1]}, argv[2]};
    for (int i = 3; i < argc; ++i) api.urls.emplace_back(argv[i]);
    for (;;) {
        Slot slot;
        if (!slot.acquire(limit)) {
            std::this_thread::sleep_for(150ms);
            continue;
        }
        auto reply = api.post("claim", Json::object());
        if (reply.code == 200) execute(api, Json::parse(reply.body));
        else if (reply.code == 400) throw std::runtime_error(reply.body);
        else {
            slot.release(); // A sleeping poller must not reserve an execution slot.
            std::this_thread::sleep_for(400ms);
        }
    }
} catch (const std::exception& e) {
    std::cerr << "uplink-worker: " << e.what() << '\n';
    return 1;
}
