// swift-tools-version: 5.10
// Fork de ProtocolKit (MIT). Base: commit 7dd6396f04371330d35799c88b9cba105a200180 (2026-10-24 08:04:30 -0500). Cambios Protocol: ver docs/FORK_RWDK.md
import PackageDescription

let package = Package(
    name: "ProtocolKit",
    defaultLocalization: "en",
    platforms: [
        .iOS(.v17),
        .macOS(.v14),
    ],
    products: [
        .library(name: "ProtocolKit", targets: ["ProtocolKit"]),
    ],
    targets: [
        .target(
            name: "ProtocolKit",
            path: "Sources/ProtocolKit",
            resources: [
                .process("Resources/Localizations"),
            ]
        ),
        .testTarget(
            name: "ProtocolKitTests",
            dependencies: ["ProtocolKit"],
            path: "Tests/ProtocolKitTests",
            exclude: ["Fixtures"]   // T-04: ccm_vectors.json se carga por #filePath; sin resources para no tapar Bundle.module del paquete
        ),
    ]
)
