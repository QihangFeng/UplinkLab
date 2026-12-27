cmake_minimum_required(VERSION 3.20)
project(UplinkLab LANGUAGES CXX)

if(NOT CMAKE_SYSTEM_NAME STREQUAL "Linux")
    message(FATAL_ERROR "UplinkLab requires Linux network namespaces. On Windows, build inside WSL2.")
endif()

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
add_compile_options(-Wall -Wextra -Wpedantic)

add_library(uplink_network src/network/session.cpp src/experiment/profile.cpp)
target_include_directories(uplink_network PUBLIC src)

add_executable(link-probe tests/link_probe.cpp)
target_link_libraries(link-probe PRIVATE uplink_network)

option(UPLINK_WORKER "Build the HTTP worker with libcurl and nlohmann-json" OFF)
if(UPLINK_WORKER)
    find_package(nlohmann_json REQUIRED)
    find_library(CURL_LIBRARY NAMES curl libcurl.so.4 REQUIRED)
    add_executable(uplink-worker apps/worker.cpp)
    target_link_libraries(uplink-worker PRIVATE nlohmann_json::nlohmann_json ${CURL_LIBRARY})
endif()

enable_testing()
add_test(NAME network-check COMMAND unshare -Ur python3
    ${CMAKE_CURRENT_SOURCE_DIR}/../tests/network_check.py $<TARGET_FILE:link-probe> -v)
set_tests_properties(network-check PROPERTIES LABELS linux TIMEOUT 50)

find_package(Threads REQUIRED)
add_library(uplink_traffic src/traffic/trial.cpp src/measurement/alarms.cpp)
target_link_libraries(uplink_traffic PUBLIC uplink_network Threads::Threads)
add_executable(uplink-trial apps/trial.cpp)
target_link_libraries(uplink-trial PRIVATE uplink_traffic)

add_executable(measurement-test tests/measurement_test.cpp)
target_link_libraries(measurement-test PRIVATE uplink_traffic)
add_test(NAME measurement-test COMMAND measurement-test)
add_test(NAME traffic-check COMMAND unshare -Ur python3
    ${CMAKE_CURRENT_SOURCE_DIR}/../tests/traffic_check.py $<TARGET_FILE:uplink-trial> -v)
set_tests_properties(traffic-check PROPERTIES LABELS linux TIMEOUT 80 RUN_SERIAL TRUE)
