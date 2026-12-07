import Foundation
import Network
import Security

final class InstallTrustProfile {
  private let certificate: Data
  private let onStop: () -> Void
  private let queue = DispatchQueue(label: "app.grocer.install-profile")
  private let path = "/\(UUID().uuidString)/Grocer.mobileconfig"
  private var listener: NWListener?
  private var connections: [ObjectIdentifier: NWConnection] = [:]
  private var completion: ((Result<URL, Error>) -> Void)?
  private var stopped = false

  init(certificate: Data, onStop: @escaping () -> Void = {}) {
    self.certificate = certificate
    self.onStop = onStop
  }

  func start(completion: @escaping (Result<URL, Error>) -> Void) {
    queue.async {
      guard !self.stopped, self.listener == nil else {
        DispatchQueue.main.async { completion(.failure(URLError(.cancelled))) }
        return
      }
      self.completion = completion
      do {
        let address = try LANAddress.current()
        let profile = try self.profileData()
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: NWEndpoint.Host(address.host), port: .any)
        let listener = try NWListener(using: parameters)
        self.listener = listener
        listener.stateUpdateHandler = { [weak self] state in
          guard let self, !self.stopped else { return }
          switch state {
          case .ready:
            let host = address.host.contains(":") ? "[\(address.host)]" : address.host
            guard let port = self.listener?.port, let url = URL(string: "http://\(host):\(port.rawValue)\(self.path)") else {
              self.finish(URLError(.badURL)); return
            }
            let ready = self.completion
            self.completion = nil
            DispatchQueue.main.async { ready?(.success(url)) }
          case .failed(let error): self.finish(error)
          case .cancelled: self.finish()
          default: break
          }
        }
        listener.newConnectionHandler = { [weak self] connection in
          guard let self, !self.stopped, self.connections.count < 8 else { connection.cancel(); return }
          self.connections[ObjectIdentifier(connection)] = connection
          connection.start(queue: self.queue)
          self.read(connection, Data(), profile)
          self.queue.asyncAfter(deadline: .now() + 8) { [weak self, weak connection] in
            if let connection { self?.close(connection) }
          }
        }
        listener.start(queue: self.queue)
        self.queue.asyncAfter(deadline: .now() + 60) { [weak self] in self?.finish() }
      } catch {
        self.finish(error)
      }
    }
  }

  func stop() { queue.async { self.finish() } }

  deinit {
    listener?.cancel()
    for connection in connections.values { connection.cancel() }
  }

  private func profileData() throws -> Data {
    guard let root = SecCertificateCreateWithData(nil, certificate as CFData),
          let name = SecCertificateCopySubjectSummary(root) as String? else {
      throw URLError(.cannotDecodeContentData)
    }
    let payload: [String: Any] = [
      "PayloadType": "com.apple.security.root", "PayloadVersion": 1,
      "PayloadIdentifier": "app.grocer.mobile.local-install.root",
      "PayloadUUID": "B9B39607-24CA-4B5B-B734-A6E58726CE80",
      "PayloadDisplayName": name, "PayloadContent": certificate
    ]
    let profile: [String: Any] = [
      "PayloadType": "Configuration", "PayloadVersion": 1,
      "PayloadIdentifier": "app.grocer.mobile.local-install",
      "PayloadUUID": "324A4EA5-59D7-46E1-B69C-769374D00E46",
      "PayloadDisplayName": "Grocer Local Installation",
      "PayloadDescription": "Adds the certificate Grocer created on this device for local app installation.",
      "PayloadContent": [payload]
    ]
    return try PropertyListSerialization.data(fromPropertyList: profile, format: .xml, options: 0)
  }

  private func read(_ connection: NWConnection, _ buffer: Data, _ profile: Data) {
    connection.receive(minimumIncompleteLength: 1, maximumLength: 8192 - buffer.count) {
      [weak self] chunk, _, complete, error in
      guard let self, self.connections[ObjectIdentifier(connection)] != nil else { return }
      var buffer = buffer
      if let chunk { buffer.append(chunk) }
      if let end = buffer.range(of: Data("\r\n\r\n".utf8)) {
        let headers = String(decoding: buffer[..<end.lowerBound], as: UTF8.self)
        let request = headers.components(separatedBy: "\r\n")[0].split(separator: " ")
        let valid = request.count == 3 && request[1] == self.path &&
          (request[0] == "GET" || request[0] == "HEAD") &&
          (request[2] == "HTTP/1.1" || request[2] == "HTTP/1.0")
        var response = Data((valid
          ? "HTTP/1.1 200 OK\r\nContent-Type: application/x-apple-aspen-config\r\nContent-Length: \(profile.count)"
          : "HTTP/1.1 404 Not Found\r\nContent-Length: 0").utf8)
        response.append(Data("\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n".utf8))
        if valid, request[0] == "GET" { response.append(profile) }
        connection.send(content: response, completion: .contentProcessed { [weak self] _ in self?.close(connection) })
      } else if buffer.count == 8192 || complete || error != nil || chunk?.isEmpty != false {
        self.close(connection)
      } else {
        self.read(connection, buffer, profile)
      }
    }
  }

  private func close(_ connection: NWConnection) {
    if connections.removeValue(forKey: ObjectIdentifier(connection)) != nil { connection.cancel() }
  }

  private func finish(_ cause: Error = URLError(.cancelled)) {
    guard !stopped else { return }
    stopped = true
    listener?.cancel()
    listener = nil
    for connection in connections.values { connection.cancel() }
    connections.removeAll()
    let pending = completion
    completion = nil
    DispatchQueue.main.async {
      pending?(.failure(cause))
      self.onStop()
    }
  }
}
