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

enable_testing()
add_test(NAME network-check COMMAND unshare -Ur python3
    ${CMAKE_CURRENT_SOURCE_DIR}/../tests/network_check.py $<TARGET_FILE:link-probe> -v)
set_tests_properties(network-check PROPERTIES LABELS linux TIMEOUT 50)
