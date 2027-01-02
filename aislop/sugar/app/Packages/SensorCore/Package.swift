// swift-tools-version: 5.10
import PackageDescription

let package = Package(
    name: "SensorCore",
    platforms: [
        .iOS(.v17),
        .macOS(.v14),
    ],
    products: [
        .library(name: "SensorCore", targets: ["SensorCore"]),
    ],
    dependencies: [
        .package(path: "../ProtocolKit"),
    ],
    targets: [
        .target(
            name: "SensorCore",
            dependencies: ["ProtocolKit"]
        ),
        .testTarget(
            name: "SensorCoreTests",
            dependencies: ["SensorCore", "ProtocolKit"],
            path: "Tests/SensorCoreTests",
            exclude: ["Fixtures"]
        ),
    ]
)
