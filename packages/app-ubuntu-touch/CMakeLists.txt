cmake_minimum_required(VERSION 3.16)
project(portal-gems VERSION 1.0.0 LANGUAGES CXX)

# A test build is a package of its own, beside the released app and without
# its pairings, and only it can be driven over adb.
option(PG_TEST "Build PortalGems Test" OFF)
if(PG_TEST)
    set(PG_PACKAGE "portal-gems-test.yenis")
    set(PG_TITLE "PortalGems Test")
else()
    set(PG_PACKAGE "portal-gems.yenis")
    set(PG_TITLE "PortalGems")
endif()

# The engine, by the Rust that comes with Clickable's image. Cargo knows
# itself what has changed, so it is asked every time.
if(CMAKE_LIBRARY_ARCHITECTURE STREQUAL "aarch64-linux-gnu")
    set(PG_RUST_TARGET "aarch64-unknown-linux-gnu")
elseif(CMAKE_LIBRARY_ARCHITECTURE STREQUAL "x86_64-linux-gnu")
    set(PG_RUST_TARGET "x86_64-unknown-linux-gnu")
else()
    message(FATAL_ERROR "No Rust target for '${CMAKE_LIBRARY_ARCHITECTURE}'")
endif()
if(DEFINED ENV{CLICKABLE_RUST_CHANNEL})
    set(PG_CARGO cargo "+$ENV{CLICKABLE_RUST_CHANNEL}")
else()
    set(PG_CARGO cargo)
endif()
set(PG_ENGINE "${CMAKE_SOURCE_DIR}/../../native/wormhole-ut")
set(PG_ENGINE_TARGET "${CMAKE_BINARY_DIR}/cargo")
set(PG_ENGINE_LIB "${PG_ENGINE_TARGET}/${PG_RUST_TARGET}/release/libwormhole_ut.a")
add_custom_target(engine
    COMMAND ${CMAKE_COMMAND} -E env "CARGO_HOME=${CMAKE_BINARY_DIR}/cargo-home"
            ${PG_CARGO} build --release --locked --lib --target ${PG_RUST_TARGET}
            --target-dir ${PG_ENGINE_TARGET}
    WORKING_DIRECTORY ${PG_ENGINE}
    BYPRODUCTS ${PG_ENGINE_LIB}
    USES_TERMINAL)

if(NOT EXISTS "${CMAKE_SOURCE_DIR}/qml/js/core.js")
    message(FATAL_ERROR "The shared code is not built: node js/build.mjs")
endif()

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_AUTOMOC ON)
find_package(Qt5 5.15 REQUIRED COMPONENTS Core DBus Gui Qml Quick)
find_package(Threads REQUIRED)

add_executable(portal-gems src/main.cpp src/engine.cpp src/engine.h src/files.cpp src/files.h src/host.cpp src/host.h)
add_dependencies(portal-gems engine)
target_compile_options(portal-gems PRIVATE -Wall -Wextra)
target_include_directories(portal-gems PRIVATE ${PG_ENGINE}/include)
# The click's own folder is where the app is started in.
set(PG_QML_DIR "qml" CACHE STRING "Where the app finds its QML")
target_compile_definitions(portal-gems PRIVATE
    PG_PACKAGE="${PG_PACKAGE}" PG_VERSION="${PROJECT_VERSION}" PG_QML_DIR="${PG_QML_DIR}"
    PG_TEST=$<BOOL:${PG_TEST}>)
target_link_libraries(portal-gems PRIVATE
    "${PG_ENGINE_LIB}" Qt5::Core Qt5::DBus Qt5::Gui Qt5::Qml Qt5::Quick Threads::Threads ${CMAKE_DL_LIBS} m)

configure_file(manifest.json.in manifest.json @ONLY)
configure_file(portal-gems.desktop.in portal-gems.desktop @ONLY)

install(TARGETS portal-gems DESTINATION "lib/${CMAKE_LIBRARY_ARCHITECTURE}/bin")
if(PG_TEST)
    install(DIRECTORY qml DESTINATION .)
else()
    install(DIRECTORY qml DESTINATION .
        PATTERN "CoreTests.qml" EXCLUDE
        PATTERN "Drive.qml" EXCLUDE
        PATTERN "Remote.qml" EXCLUDE
        PATTERN "coretests.js" EXCLUDE)
endif()
install(FILES
    ${CMAKE_CURRENT_BINARY_DIR}/manifest.json
    ${CMAKE_CURRENT_BINARY_DIR}/portal-gems.desktop
    portal-gems.apparmor
    portal-gems.content-hub.json
    DESTINATION .)
install(FILES ../../assets/logo.png DESTINATION assets RENAME icon.png)
