#!/usr/bin/env bash
# Builds native/keeper-doc for Apple's platforms, and the Swift that calls it,
# into apps/ios/KeeperDocument. On a Mac with Xcode and Rust.
#
#   scripts/document.sh          this Mac, the iPhone and its simulator
#   scripts/document.sh --host   this Mac only: enough for `swift test`
set -euo pipefail

here="$(cd "$(dirname "$0")/.." && pwd)"
crate="$here/../../native/keeper-doc"
package="$here/KeeperDocument"
work="$(mktemp -d)"

targets=(aarch64-apple-darwin)
if [[ "${1:-}" != "--host" ]]; then
  targets+=(aarch64-apple-ios aarch64-apple-ios-sim)
fi

cd "$crate"
export MACOSX_DEPLOYMENT_TARGET=14.0 IPHONEOS_DEPLOYMENT_TARGET=17.0
# libopus is built with cmake, which has to be told which iPhone it is for.
phones="$here/../desktop/src-tauri/mobile/cmake"
export CMAKE_TOOLCHAIN_FILE_aarch64_apple_ios="$phones/ios-device.cmake" CMAKE_TOOLCHAIN_FILE_aarch64_apple_ios_sim="$phones/ios-simulator.cmake"
rustup target add "${targets[@]}"
# The names of things are read from a build that still has them; the app gets the small one.
cargo build --locked
cargo run --locked --quiet --features bindings --bin bindings -- generate \
  --library target/debug/libkeeper_doc.dylib --language swift --no-format --out-dir "$work/swift"

mkdir -p "$work/headers" "$package/Sources/KeeperDocument"
cp "$work/swift/KeeperDocumentFFI.h" "$work/headers/"
cp "$work/swift/KeeperDocumentFFI.modulemap" "$work/headers/module.modulemap"
cp "$work/swift/KeeperDocument.swift" "$package/Sources/KeeperDocument/KeeperDocument.swift"

libraries=()
for target in "${targets[@]}"; do
  cargo build --locked --release --target "$target"
  libraries+=(-library "target/$target/release/libkeeper_doc.a" -headers "$work/headers")
done
rm -rf -- "${package:?}/KeeperDocumentFFI.xcframework"
xcodebuild -create-xcframework "${libraries[@]}" -output "$package/KeeperDocumentFFI.xcframework"
