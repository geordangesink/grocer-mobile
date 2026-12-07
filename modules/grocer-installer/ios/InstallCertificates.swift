import CryptoKit
import Foundation
import Security

struct InstallCertificates: Codable {
  let root: Data
  let issuerName: Data
  let keyID: Data
  let tag: Data
  let expires: Date

  static func authority(key: SecKey, tag: Data) throws -> Self {
    var error: Unmanaged<CFError>?
    guard let publicKey = SecKeyCopyPublicKey(key),
          let point = SecKeyCopyExternalRepresentation(publicKey, &error) else {
      throw error?.takeRetainedValue() as Error? ?? CocoaError(.coderInvalidValue)
    }
    let publicPoint = try P256.Signing.PublicKey(x963Representation: point as Data)
    let name = name("Grocer Local Installation " + UUID().uuidString.suffix(12))
    let expires = Date().addingTimeInterval(5 * 365 * 86400)
    let keyID = Data(SHA256.hash(data: publicPoint.x963Representation).prefix(20))
    let ca = Data([0x30, 0x06, 0x01, 0x01, 0xff, 0x02, 0x01, 0x00])
    let root = try certificate(for: publicPoint, name: name, issuerName: name, issuer: key, expires: expires,
      extensions: DER.sequence(ext(19, ca, critical: true), ext(15, DER.tag(0x03, [1, 0x06]), critical: true),
                               ext(14, DER.tag(0x04, keyID))))
    return Self(root: root, issuerName: name, keyID: keyID, tag: tag, expires: expires)
  }

  func leaf(for address: LANAddress, publicKey: P256.Signing.PublicKey, issuer: SecKey) throws -> Data {
    try Self.certificate(for: publicKey, name: Self.name("Grocer LAN Installer"), issuerName: issuerName,
      issuer: issuer, expires: min(expires, Date().addingTimeInterval(86400)), extensions: DER.sequence(
        Self.ext(19, DER.sequence(), critical: true),
        Self.ext(15, DER.tag(0x03, [7, 0x80]), critical: true),
        Self.ext(37, DER.sequence(DER.tag(0x06, [0x2b, 6, 1, 5, 5, 7, 3, 1]))),
        Self.ext(17, DER.sequence(DER.tag(0x87, address.bytes))),
        Self.ext(35, DER.sequence(DER.tag(0x80, keyID)))
      ))
  }

  private static func certificate(for subject: P256.Signing.PublicKey, name: Data, issuerName: Data, issuer: SecKey,
                                  expires: Date, extensions: Data) throws -> Data {
    let algorithm = DER.sequence(DER.tag(0x06, [0x2a, 0x86, 0x48, 0xce, 0x3d, 4, 3, 2]))
    let serial = withUnsafeBytes(of: UUID().uuid) { Data([0x01]) + Data($0) }
    let validity = DER.sequence(time(Date().addingTimeInterval(-300)), time(expires))
    let body = DER.sequence(DER.tag(0xa0, DER.tag(0x02, [2])), DER.tag(0x02, serial),
                            algorithm, issuerName, validity, name, subject.derRepresentation,
                            DER.tag(0xa3, extensions))
    var error: Unmanaged<CFError>?
    guard let signature = SecKeyCreateSignature(issuer, .ecdsaSignatureMessageX962SHA256, body as CFData, &error) else {
      throw error?.takeRetainedValue() as Error? ?? CocoaError(.coderInvalidValue)
    }
    return DER.sequence(body, algorithm, DER.tag(0x03, Data([0]) + (signature as Data)))
  }

  private static func name(_ text: String) -> Data {
    let cn = DER.sequence(DER.tag(0x06, [0x55, 4, 3]), DER.tag(0x0c, Data(text.utf8)))
    return DER.sequence(DER.tag(0x31, cn))
  }

  private static func time(_ date: Date) -> Data {
    let format = DateFormatter()
    format.locale = Locale(identifier: "en_US_POSIX")
    format.timeZone = TimeZone(secondsFromGMT: 0)
    format.dateFormat = "yyyyMMddHHmmss'Z'"
    let text = format.string(from: date)
    let utcTime = text.prefix(4) >= "1950" && text.prefix(4) < "2050"
    return DER.tag(utcTime ? 0x17 : 0x18, Data((utcTime ? text.dropFirst(2) : text[...]).utf8))
  }

  private static func ext(_ id: UInt8, _ value: Data, critical: Bool = false) -> Data {
    let oid = DER.tag(0x06, [0x55, 0x1d, id])
    let flag = critical ? DER.tag(0x01, [0xff]) : Data()
    return DER.sequence(oid, flag, DER.tag(0x04, value))
  }
}

private enum DER {
  static func sequence(_ fields: Data...) -> Data { tag(0x30, fields.reduce(Data(), +)) }

  static func tag(_ type: UInt8, _ bytes: some Collection<UInt8>) -> Data {
    let length = bytes.count
    let size = withUnsafeBytes(of: length.bigEndian) { Array($0.drop(while: { $0 == 0 })) }
    let header = length < 128 ? [type, UInt8(length)] : [type, UInt8(0x80 + size.count)] + size
    return Data(header) + bytes
  }
}
