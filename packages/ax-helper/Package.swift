// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "CampusOSAXHelper",
    platforms: [.macOS(.v13)],
    products: [
        .executable(name: "campusos-ax-helper", targets: ["CampusOSAXHelper"]),
        .library(name: "CampusOSAXProtocol", targets: ["CampusOSAXProtocol"]),
    ],
    targets: [
        .target(name: "CampusOSAXProtocol"),
        .executableTarget(name: "CampusOSAXHelper", dependencies: ["CampusOSAXProtocol"]),
        .testTarget(name: "CampusOSAXProtocolTests", dependencies: ["CampusOSAXProtocol"]),
    ]
)
