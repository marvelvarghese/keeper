// swift-tools-version: 5.10
// A page's document for the iPhone app: the Swift that UniFFI writes for
// native/keeper-doc, over that crate. Both are made by ../scripts/document.sh,
// never committed: run it once before opening this.
import PackageDescription

let package = Package(
    name: "KeeperDocument",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [.library(name: "KeeperDocument", targets: ["KeeperDocument", "KeeperEditor", "KeeperFrame"])],
    targets: [
        .binaryTarget(name: "KeeperDocumentFFI", path: "KeeperDocumentFFI.xcframework"),
        .target(name: "KeeperDocument", dependencies: ["KeeperDocumentFFI"]),
        // What a text field says, turned into edits: no UIKit in it.
        .target(name: "KeeperEditor", dependencies: ["KeeperDocument"]),
        // The rules of the frame around the pages, without a screen.
        .target(name: "KeeperFrame"),
        .testTarget(name: "KeeperDocumentTests", dependencies: ["KeeperDocument"]),
        .testTarget(name: "KeeperEditorTests", dependencies: ["KeeperEditor"]),
        .testTarget(name: "KeeperFrameTests", dependencies: ["KeeperFrame"]),
    ]
)
