import Darwin
import Foundation

struct LANAddress {
  let host: String
  let bytes: Data

  var isPrivate: Bool {
    if bytes.count == 16 { return bytes[0] == 0xfd }
    return bytes[0] == 10 || (bytes[0] == 172 && (16...31).contains(bytes[1])) ||
      (bytes[0] == 192 && bytes[1] == 168)
  }

  static func current() throws -> Self {
    var first: UnsafeMutablePointer<ifaddrs>?
    guard getifaddrs(&first) == 0 else { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .ENETDOWN) }
    defer { freeifaddrs(first) }
    var choices: [(rank: Int, index: UInt32, address: Self)] = []
    var item = first
    while let entry = item?.pointee {
      item = entry.ifa_next
      let flags = Int32(bitPattern: entry.ifa_flags)
      let name = String(cString: entry.ifa_name)
      guard flags & IFF_UP != 0, flags & IFF_RUNNING != 0, flags & (IFF_LOOPBACK | IFF_POINTOPOINT) == 0,
            name.hasPrefix("en"), let index = UInt32(name.dropFirst(2)), let socket = entry.ifa_addr else { continue }
      let family = Int32(socket.pointee.sa_family)
      let bytes: Data
      let rank: Int
      if family == AF_INET {
        var address = socket.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { $0.pointee.sin_addr }
        bytes = withUnsafeBytes(of: &address) { Data($0) }
        guard bytes[0] != 0, bytes[0] != 127, bytes[0] < 224 else { continue }
        rank = bytes[0] == 169 && bytes[1] == 254 ? 2 : 0
      } else if family == AF_INET6 {
        var address = socket.withMemoryRebound(to: sockaddr_in6.self, capacity: 1) { $0.pointee.sin6_addr }
        bytes = withUnsafeBytes(of: &address) { Data($0) }
        guard (bytes[0] & 0xfe) == 0xfc || (bytes[0] & 0xe0) == 0x20 else { continue }
        rank = 1
      } else { continue }
      var buffer = [CChar](repeating: 0, count: Int(INET6_ADDRSTRLEN))
      guard bytes.withUnsafeBytes({ inet_ntop(family, $0.baseAddress, &buffer, socklen_t(buffer.count)) }) != nil else { continue }
      let candidate = Self(host: String(cString: buffer), bytes: bytes)
      choices.append((candidate.isPrivate ? rank : rank + 3, index, candidate))
    }
    guard let selected = choices.min(by: { ($0.rank, $0.index) < ($1.rank, $1.index) }) else {
      throw NSError(domain: "Grocer.LAN", code: 1, userInfo: [
        NSLocalizedDescriptionKey: "Connect this iPhone to Wi-Fi or Ethernet to host the installer on your local network."
      ])
    }
    return selected.address
  }
}
