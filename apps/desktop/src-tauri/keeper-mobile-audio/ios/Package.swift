// swift-tools-version:5.3
// keeper-meetings KG-13: the iOS half of the keeper-mobile-audio plugin.
// Built by tauri-plugin's build script when the app is built for iOS; the
// Tauri package is the one it writes to ../.tauri/tauri-api.

import PackageDescription

let package = Package(
  name: "tauri-plugin-keeper-mobile-audio",
  platforms: [
    .macOS(.v10_13),
    .iOS(.v14),
  ],
  products: [
    .library(
      name: "tauri-plugin-keeper-mobile-audio",
      type: .static,
      targets: ["tauri-plugin-keeper-mobile-audio"])
  ],
  dependencies: [
    .package(name: "Tauri", path: "../.tauri/tauri-api")
  ],
  targets: [
    .target(
      name: "tauri-plugin-keeper-mobile-audio",
      dependencies: [
        .byName(name: "Tauri")
      ],
      path: "Sources/KeeperMobileAudio")
  ]
)
