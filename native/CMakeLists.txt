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
add_executable(allocation-test tests/allocation_test.cpp)
target_include_directories(allocation-test PRIVATE src)
add_test(NAME allocation-test COMMAND allocation-test)

option(UPLINK_GATEWAYS "Build the shared uplink trial and gRPC controller" OFF)
if(UPLINK_GATEWAYS)
    find_package(nlohmann_json REQUIRED)
    find_package(PkgConfig REQUIRED)
    pkg_check_modules(GRPC REQUIRED IMPORTED_TARGET grpc++ protobuf)
    find_program(PROTOC protoc REQUIRED)
    find_program(GRPC_PLUGIN grpc_cpp_plugin REQUIRED)
    set(PROTO_ROOT ${CMAKE_CURRENT_SOURCE_DIR}/../contracts/proto)
    add_custom_command(
        OUTPUT gateway.pb.cc gateway.pb.h gateway.grpc.pb.cc gateway.grpc.pb.h
        COMMAND ${PROTOC} -I ${PROTO_ROOT} --cpp_out=. --grpc_out=.
                --plugin=protoc-gen-grpc=${GRPC_PLUGIN} ${PROTO_ROOT}/gateway.proto
        DEPENDS ${PROTO_ROOT}/gateway.proto VERBATIM)
    add_library(gateway_rpc gateway.pb.cc gateway.grpc.pb.cc)
    target_include_directories(gateway_rpc PUBLIC ${CMAKE_CURRENT_BINARY_DIR} src)
    target_link_libraries(gateway_rpc PUBLIC PkgConfig::GRPC)
    add_executable(uplink-controller apps/controller.cpp)
    target_link_libraries(uplink-controller PRIVATE gateway_rpc)
    add_executable(uplink-shared apps/shared.cpp)
    target_link_libraries(uplink-shared PRIVATE uplink_traffic gateway_rpc nlohmann_json::nlohmann_json)
    add_dependencies(uplink-shared uplink-controller)
endif()
add_test(NAME traffic-check COMMAND unshare -Ur python3
    ${CMAKE_CURRENT_SOURCE_DIR}/../tests/traffic_check.py $<TARGET_FILE:uplink-trial> -v)
set_tests_properties(traffic-check PROPERTIES LABELS linux TIMEOUT 80 RUN_SERIAL TRUE)
