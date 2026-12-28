import Flutter
import UIKit

@main
@objc class AppDelegate: FlutterAppDelegate, FlutterImplicitEngineDelegate {
  override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }

  func didInitializeImplicitFlutterEngine(_ engineBridge: FlutterImplicitEngineBridge) {
    GeneratedPluginRegistrant.register(with: engineBridge.pluginRegistry)
    let channel = FlutterMethodChannel(name: "delivery.app/security", binaryMessenger: engineBridge.applicationRegistrar.messenger())
    channel.setMethodCallHandler { call, result in
      if call.method == "getSecurityStatus" {
        var jailbroken = false
        #if !targetEnvironment(simulator)
        let paths = ["/Applications/Cydia.app", "/Library/MobileSubstrate/MobileSubstrate.dylib", "/bin/bash", "/usr/sbin/sshd", "/etc/apt"]
        jailbroken = paths.contains(where: { FileManager.default.fileExists(atPath: $0) })
        #endif
        result([
          "isDebuggable": _isDebuggableBuild(),
          "isDebuggerAttached": false,
          "isEmulator": _isSimulator(),
          "isRootedHint": jailbroken,
          "isTestKeys": false
        ])
      } else {
        result(FlutterMethodNotImplemented)
      }
    }
  }
}

private func _isDebuggableBuild() -> Bool {
  #if DEBUG
  return true
  #else
  return false
  #endif
}

private func _isSimulator() -> Bool {
  #if targetEnvironment(simulator)
  return true
  #else
  return false
  #endif
}
