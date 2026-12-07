import ExpoModulesCore
import Security
import UIKit

public final class GrocerInstallerModule: Module {
  private var profile: InstallTrustProfile?
  private var session: Int?
  private var backgroundTask = UIBackgroundTaskIdentifier.invalid

  public func definition() -> ModuleDefinition {
    Name("GrocerInstaller")
    Events("onLocalInstallExpired")

    AsyncFunction("hasLocalIdentity") {
      try InstallIdentity.isTrusted(for: LANAddress.current())
    }

    AsyncFunction("prepareLocalInstall") { (promise: Promise) in
      if try InstallIdentity.isTrusted(for: LANAddress.current()) {
        promise.resolve(true)
        return
      }
      guard let view = self.appContext?.utilities?.currentViewController() else {
        promise.reject("ERR_INSTALL_SETUP", "Bring Grocer to the foreground to configure local installation.")
        return
      }
      let existing = try InstallIdentity.existingSetupCertificate()
      let name = existing.flatMap { SecCertificateCreateWithData(nil, $0 as CFData) }
        .flatMap { SecCertificateCopySubjectSummary($0) as String? }
      let message = name.map {
        "In Settings → General → About → Certificate Trust Settings, enable full trust for “\($0)”. If it’s missing, install Grocer Local Installation under Profile Downloaded on the main Settings screen."
      } ?? "Allow the profile download, then complete both steps in Settings:\n\n1. Tap Profile Downloaded → Install.\n2. Under General → About → Certificate Trust Settings, turn on full trust for Grocer Local Installation.\n\nReturn to Grocer to continue."
      let alert = UIAlertController(title: existing == nil ? "Enable local installs?" : "Finish certificate setup",
                                    message: message, preferredStyle: .alert)
      alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in promise.resolve(false) })
      if existing != nil {
        let settings = UIAlertAction(title: "Open Settings", style: .default) { _ in
          guard let url = URL(string: UIApplication.openSettingsURLString) else { promise.resolve("pending"); return }
          UIApplication.shared.open(url) { _ in promise.resolve("pending") }
        }
        alert.addAction(settings)
        alert.preferredAction = settings
      }
      alert.addAction(UIAlertAction(title: existing == nil ? "Download Profile" : "Download Profile Again",
                                    style: .default) { _ in self.openProfile(promise) })
      view.present(alert, animated: true)
    }.runOnQueue(.main)

    AsyncFunction("installIdentity") {
      try InstallIdentity.credentials(for: LANAddress.current())
    }

    AsyncFunction("openInstallManifest") { (session: Int, manifest: String, promise: Promise) in
      let address = try LANAddress.current()
      guard let endpoint = URLComponents(string: manifest), endpoint.scheme == "https",
            endpoint.host?.trimmingCharacters(in: CharacterSet(charactersIn: "[]")) == address.host,
            endpoint.port != nil, endpoint.user == nil, endpoint.password == nil,
            endpoint.path.hasSuffix("/manifest.plist") else {
        promise.reject("ERR_INSTALL_NETWORK", "Your local network address changed. Tap Install on iOS again.")
        return
      }
      self.openInstaller(manifest, session: session, promise: promise)
    }.runOnQueue(.main)

    AsyncFunction("openSwarmInstallManifest") { (session: Int, packageURL: String, catalog: String, digest: String, promise: Promise) in
      let address = try LANAddress.current()
      guard address.isPrivate else {
        promise.reject("ERR_INSTALL_NETWORK", "Join a Wi-Fi or Ethernet network that assigns this iPhone a private address.")
        return
      }
      guard let endpoint = URLComponents(string: packageURL), endpoint.scheme == "https",
            endpoint.host?.trimmingCharacters(in: CharacterSet(charactersIn: "[]")) == address.host,
            let port = endpoint.port, (1...65535).contains(port),
            endpoint.user == nil, endpoint.password == nil, endpoint.query == nil, endpoint.fragment == nil,
            endpoint.percentEncodedPath.range(of: #"^/[a-f0-9]{48}/app\.ipa$"#, options: .regularExpression) != nil,
            catalog.range(of: #"^[ybndrfg8ejkmcpqxot1uwisza345h769]{51}[yo]$"#, options: .regularExpression) != nil,
            digest.range(of: #"^[a-f0-9]{64}$"#, options: .regularExpression) != nil else {
        promise.reject("ERR_INSTALL_NETWORK", "The release or local package address changed. Tap Install on iOS again.")
        return
      }
      var manifest = URLComponents()
      manifest.scheme = "https"
      manifest.host = "realpainpoints.com"
      manifest.path = "/grocer/v1/\(catalog)/manifest/\(digest).plist"
      let token = String(endpoint.percentEncodedPath.dropFirst().prefix(48))
      manifest.queryItems = [URLQueryItem(name: "host", value: address.host),
                             URLQueryItem(name: "port", value: String(port)),
                             URLQueryItem(name: "session", value: token)]
      guard let url = manifest.url else {
        promise.reject("ERR_INSTALL_URL", "Could not create the hosted manifest link.")
        return
      }
      self.openInstaller(url.absoluteString, session: session, promise: promise)
    }.runOnQueue(.main)

    AsyncFunction("endLocalInstall") { (session: Int) in
      if self.session == session { self.endSession() }
    }.runOnQueue(.main)

    OnDestroy {
      self.profile?.stop()
      DispatchQueue.main.async { self.endSession() }
    }
  }

  private func openInstaller(_ manifest: String, session: Int, promise: Promise) {
    var link = URLComponents(string: "itms-services://")
    link?.queryItems = [URLQueryItem(name: "action", value: "download-manifest"),
                        URLQueryItem(name: "url", value: manifest)]
    guard let url = link?.url else {
      promise.reject("ERR_INSTALL_URL", "Could not create the installation link.")
      return
    }

    self.endSession()
    self.session = session
    let app = UIApplication.shared
    self.backgroundTask = app.beginBackgroundTask(withName: "Serve verified IPA") { [weak self] in
      guard let self, self.session == session else { return }
      self.sendEvent("onLocalInstallExpired", ["session": session])
      self.endSession()
    }
    app.open(url) { opened in
      if opened { promise.resolve(true) }
      else {
        if self.session == session { self.endSession() }
        promise.reject("ERR_IOS_INSTALLER", "iOS could not open its installer on this device.")
      }
    }
  }

  private func endSession() {
    session = nil
    if backgroundTask != .invalid {
      UIApplication.shared.endBackgroundTask(backgroundTask)
      backgroundTask = .invalid
    }
  }

  private func openProfile(_ promise: Promise) {
    do {
      let certificate = try InstallIdentity.setupCertificate()
      self.profile?.stop()
      let app = UIApplication.shared
      var task = UIBackgroundTaskIdentifier.invalid
      let profile = InstallTrustProfile(certificate: certificate) {
        if task != .invalid {
          app.endBackgroundTask(task)
          task = .invalid
        }
      }
      self.profile = profile
      profile.start { result in
        switch result {
        case .failure(let error):
          promise.reject("ERR_INSTALL_PROFILE", error.localizedDescription)
        case .success(let url):
          task = app.beginBackgroundTask(withName: "Download Grocer profile") { [weak profile] in profile?.stop() }
          app.open(url) { opened in
            if opened { promise.resolve("pending") }
            else {
              profile.stop()
              promise.reject("ERR_INSTALL_PROFILE", "Could not open the profile in your browser.")
            }
          }
        }
      }
    } catch { promise.reject("ERR_INSTALL_IDENTITY", error.localizedDescription) }
  }
}
