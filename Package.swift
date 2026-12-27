// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "NoSignal",
    platforms: [.iOS(.v15)],
    products: [
        .library(name: "NoSignal", targets: ["NoSignal"]),
        .library(name: "NoSignalExtension", targets: ["NoSignalExtension"]),
    ],
    targets: [
        .target(name: "NoSignal", path: "sdk/ios/Sources/NoSignal", resources: [.copy("PrivacyInfo.xcprivacy")]),
        .target(name: "NoSignalExtension", path: "sdk/ios/Sources/NoSignalExtension", linkerSettings: [.linkedFramework("UserNotifications")]),
        .testTarget(name: "NoSignalTests", dependencies: ["NoSignal"], path: "sdk/ios/Tests"),
    ]
)
