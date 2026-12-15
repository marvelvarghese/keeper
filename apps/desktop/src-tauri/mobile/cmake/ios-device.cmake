# keeper-meetings KG-13: libopus for an iPhone (aarch64-apple-ios). See
# ios-simulator.cmake; wired by ../../.cargo/config.toml.
set(CMAKE_SYSTEM_NAME iOS)
set(CMAKE_OSX_SYSROOT iphoneos)
set(CMAKE_OSX_ARCHITECTURES arm64)
set(CMAKE_OSX_DEPLOYMENT_TARGET 14.0)
