// Activation app for MelonShim.dext: submits an OSSystemExtensionRequest so
// sysextd installs the dext embedded in this bundle. Modelled on MelonDMA's
// loader/mlx_activate.swift (Apache-2.0).
import Foundation
import SystemExtensions

let identifier = "com.melondma.rshim.dext"

final class Delegate: NSObject, OSSystemExtensionRequestDelegate {
    func request(_ r: OSSystemExtensionRequest, didFinishWithResult result: OSSystemExtensionRequest.Result) {
        print(result == .completed ? "RESULT: completed" : "RESULT: \(result.rawValue) (reboot may be needed)")
        exit(0)
    }
    func request(_ r: OSSystemExtensionRequest, didFailWithError error: Error) {
        let e = error as NSError
        print("FAILED: [\(e.domain) \(e.code)] \(e.localizedDescription)")
        exit(1)
    }
    func requestNeedsUserApproval(_ r: OSSystemExtensionRequest) {
        print("NEEDS APPROVAL: System Settings > General > Login Items & Extensions > Driver Extensions")
    }
    func request(_ r: OSSystemExtensionRequest,
                 actionForReplacingExtension existing: OSSystemExtensionProperties,
                 withExtension ext: OSSystemExtensionProperties) -> OSSystemExtensionRequest.ReplacementAction {
        print("REPLACE: \(existing.bundleVersion) -> \(ext.bundleVersion)")
        return .replace
    }
}

let delegate = Delegate()
let deactivate = CommandLine.arguments.contains("--deactivate")
let request = deactivate
    ? OSSystemExtensionRequest.deactivationRequest(forExtensionWithIdentifier: identifier, queue: .main)
    : OSSystemExtensionRequest.activationRequest(forExtensionWithIdentifier: identifier, queue: .main)
print("REQUEST: \(deactivate ? "deactivate" : "activate") \(identifier)")
request.delegate = delegate
OSSystemExtensionManager.shared.submitRequest(request)
RunLoop.main.run()
