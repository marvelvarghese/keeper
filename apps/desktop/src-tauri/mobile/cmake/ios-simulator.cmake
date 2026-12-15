# keeper-meetings KG-13: libopus (opusic-sys, built with cmake) for the iOS
# simulator on Apple silicon (aarch64-apple-ios-sim). The cmake crate only
# sets CMAKE_SYSTEM_NAME=iOS when cross-compiling, and CMake then defaults
# the SDK to iphoneos, which a simulator build cannot link: say which.
# Wired by ../../.cargo/config.toml (CMAKE_TOOLCHAIN_FILE_<target>).
set(CMAKE_SYSTEM_NAME iOS)
set(CMAKE_OSX_SYSROOT iphonesimulator)
set(CMAKE_OSX_ARCHITECTURES arm64)
set(CMAKE_OSX_DEPLOYMENT_TARGET 14.0)
