import CryptoKit
import Foundation
import Security

enum InstallIdentity {
  private static let service = "grocer.loopback-tls"
  private static let lock = NSLock()
  private static let recordItem: [CFString: Any] = [
    kSecClass: kSecClassGenericPassword, kSecAttrService: service, kSecAttrAccount: "certificate"
  ]

  static func isTrusted(for address: LANAddress) throws -> Bool {
    lock.lock()
    defer { lock.unlock() }
    guard let (record, issuer) = try usableAuthority(readRecord()) else { return false }
    let leaf = try record.leaf(for: address, publicKey: P256.Signing.PrivateKey().publicKey, issuer: issuer)
    return try trusted(leaf, root: record.root, host: address.host)
  }

  static func existingSetupCertificate() throws -> Data? {
    lock.lock()
    defer { lock.unlock() }
    return try usableAuthority(readRecord())?.0.root
  }

  static func credentials(for address: LANAddress) throws -> [String: String] {
    lock.lock()
    defer { lock.unlock() }
    guard let (record, issuer) = try usableAuthority(readRecord()) else { throw Failure.setup }
    let server = P256.Signing.PrivateKey()
    let leaf = try record.leaf(for: address, publicKey: server.publicKey, issuer: issuer)
    guard try trusted(leaf, root: record.root, host: address.host) else { throw Failure.trust }
    let pem = leaf.base64EncodedString(options: [.lineLength64Characters, .endLineWithLineFeed])
    return ["host": address.host, "cert": "-----BEGIN CERTIFICATE-----\n" + pem + "\n-----END CERTIFICATE-----\n",
            "key": server.pemRepresentation]
  }

  static func setupCertificate() throws -> Data {
    lock.lock()
    defer { lock.unlock() }
    let previous = try readRecord()
    if let (record, _) = try usableAuthority(previous) { return record.root }

    let tag = Data(("app.grocer.install-ca." + UUID().uuidString).utf8)
    var privateAttributes: [CFString: Any] = [
      kSecAttrIsPermanent: true, kSecAttrApplicationTag: tag
    ]
    var options: [CFString: Any] = [kSecAttrKeyType: kSecAttrKeyTypeECSECPrimeRandom, kSecAttrKeySizeInBits: 256]
    var error: Unmanaged<CFError>?
    if SecureEnclave.isAvailable {
      guard let access = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly, .privateKeyUsage, &error) else {
        throw error?.takeRetainedValue() as Error? ?? Failure.setup
      }
      options[kSecAttrTokenID] = kSecAttrTokenIDSecureEnclave
      privateAttributes[kSecAttrAccessControl] = access
    } else {
      privateAttributes[kSecAttrAccessible] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
    }
    options[kSecPrivateKeyAttrs] = privateAttributes
    guard let key = SecKeyCreateRandomKey(options as CFDictionary, &error) else {
      throw error?.takeRetainedValue() as Error? ?? Failure.setup
    }

    do {
      let record = try InstallCertificates.authority(key: key, tag: tag)
      let values: [CFString: Any] = [
        kSecValueData: try PropertyListEncoder().encode(record), kSecAttrAccessible: kSecAttrAccessibleWhenUnlockedThisDeviceOnly
      ]
      if previous == nil {
        try check(SecItemAdd(recordItem.merging(values) { _, value in value } as CFDictionary, nil))
      } else {
        try check(SecItemUpdate(recordItem as CFDictionary, values as CFDictionary))
      }
      if let previous { removeRetiredKey(previous) }
      return record.root
    } catch {
      SecItemDelete(keyItem(tag) as CFDictionary)
      throw error
    }
  }

  private static func usableAuthority(_ data: Data?) throws -> (InstallCertificates, SecKey)? {
    guard let data, let record = try? PropertyListDecoder().decode(InstallCertificates.self, from: data),
          record.expires > Date(), SecCertificateCreateWithData(nil, record.root as CFData) != nil else { return nil }
    var query = keyItem(record.tag)
    query[kSecReturnRef] = true
    var item: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &item)
    if status == errSecItemNotFound { return nil }
    try check(status)
    guard let item, CFGetTypeID(item) == SecKeyGetTypeID() else { throw Failure.setup }
    return (record, item as! SecKey)
  }

  private static func keyItem(_ tag: Data) -> [CFString: Any] {
    [kSecClass: kSecClassKey, kSecAttrKeyClass: kSecAttrKeyClassPrivate, kSecAttrApplicationTag: tag]
  }

  private static func removeRetiredKey(_ data: Data) {
    if let record = try? PropertyListDecoder().decode(InstallCertificates.self, from: data) {
      SecItemDelete(keyItem(record.tag) as CFDictionary)
    } else {
      struct LegacyPair: Decodable { let leaf: Data }
      let leaf = (try? PropertyListDecoder().decode(LegacyPair.self, from: data))?.leaf ?? data
      SecItemDelete(keyItem(Data(service.utf8) + Data(SHA256.hash(data: leaf))) as CFDictionary)
    }
  }

  private static func readRecord() throws -> Data? {
    var query = recordItem
    query[kSecReturnData] = true
    var item: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &item)
    if status == errSecItemNotFound { return nil }
    try check(status)
    guard let data = item as? Data else { throw Failure.setup }
    return data
  }

  private static func trusted(_ leaf: Data, root: Data, host: String) throws -> Bool {
    guard let cert = SecCertificateCreateWithData(nil, leaf as CFData),
          let ca = SecCertificateCreateWithData(nil, root as CFData) else { throw Failure.setup }
    var result: SecTrust?
    try check(SecTrustCreateWithCertificates([cert, ca] as CFArray, SecPolicyCreateSSL(true, host as CFString), &result))
    guard let trust = result else { throw Failure.trust }
    try check(SecTrustSetNetworkFetchAllowed(trust, false))
    return SecTrustEvaluateWithError(trust, nil)
  }

  private static func check(_ status: OSStatus) throws {
    if status != errSecSuccess { throw NSError(domain: NSOSStatusErrorDomain, code: Int(status)) }
  }

  private enum Failure: LocalizedError {
    case setup, trust
    var errorDescription: String? {
      switch self {
      case .setup: return "Set up local installation on this iPhone."
      case .trust: return "Install the Grocer profile and enable full trust in Settings."
      }
    }
  }
}
