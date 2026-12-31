#include "allocation/policy.hpp"
#include "allocation/control.hpp"

#include <stdexcept>

using namespace uplink;

int main() {
    auto require = [](bool ok) { if (!ok) throw std::runtime_error("allocation invariant"); };
    require(weighted(12000, {2000, 20000}, {1000, 1000}, {1, 1}).rates == Pair{2000, 10000});
    require(weighted(12000, {20000, 1500}, {1000, 1000}, {1, 2}).rates == Pair{10500, 1500});
    require(weighted(11000, {20000, 20000}, {1000, 1000}, {1, 2}).rates == Pair{4000, 7000});
    auto low = weighted(1500, {9000, 9000}, {1000, 2000}, {1, 1});
    require(low.shortfall && low.rates == Pair{500, 1000});
    for (int budget = 0; budget < 20000; ++budget) {
        auto [rates, shortfall] = weighted(budget, {3200, 18000}, {1000, 2000}, {3, 1});
        require(rates[0] + rates[1] <= budget && shortfall == (budget < 3000));
        if (!shortfall) require(rates[0] >= 1000 && rates[1] >= 2000);
    }
    require(!newer(2, 4, 1, 99, 0, 10));
    require(!newer(2, 4, 2, 3, 0, 10));
    require(!newer(2, 4, 2, 4, 0, 10));
    require(!newer(2, 4, 3, 1, 10, 10));
    require(newer(2, 4, 3, 1, 0, 10));
    Reservation peer;
    peer.issue(5000, 10);
    require(wait_us(peer.expiry - 1000, peer.expiry, 25000) == 1000);
    require(wait_us(peer.expiry, peer.expiry, 100000) == 0);
    require(wait_us(peer.expiry + 1, peer.expiry, 100000) == 0);
    require(wait_us(100, 0, 25000) == 25000);
    peer.issue(2000, peer.expiry + 1);
    peer.observe(1000, false);
    require(peer.kbit == 5000);
    peer.observe(1000, true);
    require(peer.kbit == fallback_kbit);
}
