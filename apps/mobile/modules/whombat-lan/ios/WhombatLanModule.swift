import ExpoModulesCore
import Network

/**
 * `WhombatLan` (iOS): finds services of one DNS-SD type on the Wi-Fi, so a person with no Whombat yet can add the
 * Whombat Home box next to them (`modules/whombat-lan/index.ts` reads what the box says about itself).
 *
 * `browse(type, timeoutMs)` resolves with `[{name, addresses, port, txt}]` (IPv4 addresses only; iOS doesn't tell the
 * host name this way, so `host` is left out) or rejects with `denied` (the person said no to the local network),
 * `unavailable` (no network to browse) or `failed`. The type must be listed in the app's `NSBonjourServices`.
 */
public final class WhombatLanModule: Module {
  public func definition() -> ModuleDefinition {
    Name("WhombatLan")

    AsyncFunction("browse") { (serviceType: String, timeoutMs: Int, promise: Promise) in
      LanBrowse(type: serviceType, timeoutMs: timeoutMs, promise: promise).start()
    }
  }
}

/** iOS's DNS-SD error for an app the person didn't allow on the local network (`kDNSServiceErr_PolicyDenied`). */
private let policyDenied: Int32 = -65570

private func isPolicyDenied(_ error: NWError) -> Bool {
  if case let .dns(code) = error { return Int32(code) == policyDenied }
  return false
}

/**
 * One browse, on a serial queue of its own: the browser's and every connection's handlers run there, so its state
 * needs no locks. It keeps itself alive until the deadline (the timer holds it) and lets go of every handler when it
 * ends.
 *
 * An address comes from a short TCP connection to each service the browser found, forced to IPv4, reading the address
 * it reached (`currentPath.remoteEndpoint`). That is the Network framework's own way, the same local-network
 * permission as the browser, and not deprecated as `NetService` is; and it only names a box that really answers on
 * its port, so a record left behind by a box that was just unplugged doesn't become a box the app offers. The box
 * sees a connection open and close straight away, which it handles like any dropped client.
 */
private final class LanBrowse {
  private let queue = DispatchQueue(label: "com.whombat.lan.browse")
  private let promise: Promise
  private let browser: NWBrowser
  private let timeout: DispatchTimeInterval

  private var connections: [String: NWConnection] = [:]
  /** The latest TXT record of each service: a box can change it (paired) while the browse runs. */
  private var records: [String: [String: String]] = [:]
  private var addresses: [String: (address: String, port: Int)] = [:]
  /** Names in the order they were found. */
  private var order: [String] = []
  private var denied = false
  private var offline = false
  private var done = false

  init(type: String, timeoutMs: Int, promise: Promise) {
    self.promise = promise
    let parameters = NWParameters()
    parameters.includePeerToPeer = false
    browser = NWBrowser(for: .bonjourWithTXTRecord(type: type, domain: nil), using: parameters)
    timeout = .milliseconds(min(max(timeoutMs, 500), 30_000))
  }

  func start() {
    browser.stateUpdateHandler = { [self] state in
      switch state {
      case .ready:
        denied = false
        offline = false
      case let .waiting(error):
        // While iOS asks the person about the local network the browser waits with the policy error, and it goes on
        // to `ready` once they allow it: only a refusal still there at the deadline counts.
        if isPolicyDenied(error) { denied = true } else { offline = true }
      case let .failed(error):
        finish(failure: isPolicyDenied(error) ? "denied" : "failed", message: "\(error)")
      default:
        break
      }
    }
    browser.browseResultsChangedHandler = { [self] results, _ in
      for result in results { consider(result) }
    }
    browser.start(queue: queue)
    queue.asyncAfter(deadline: .now() + timeout) { [self] in
      finish(failure: nil, message: nil)
    }
  }

  private func consider(_ result: NWBrowser.Result) {
    guard !done, case let .service(name, _, _, _) = result.endpoint else { return }
    if case let .bonjour(record) = result.metadata { records[name] = record.dictionary }
    guard connections[name] == nil else { return }
    order.append(name)

    let parameters = NWParameters.tcp
    parameters.includePeerToPeer = false
    if let ip = parameters.defaultProtocolStack.internetProtocol as? NWProtocolIP.Options { ip.version = .v4 }
    let connection = NWConnection(to: result.endpoint, using: parameters)
    connections[name] = connection
    connection.stateUpdateHandler = { [self] state in
      switch state {
      case .ready:
        if case let .hostPort(host, port)? = connection.currentPath?.remoteEndpoint,
           case let .ipv4(address) = host {
          addresses[name] = (dotted(address), Int(port.rawValue))
        }
        connection.cancel()
      case let .waiting(error):
        if isPolicyDenied(error) { denied = true }
      case .failed:
        connection.cancel()
      default:
        break
      }
    }
    connection.start(queue: queue)
  }

  /** `192.168.1.20`, from the four bytes: the address's description can carry an interface (`%en0`). */
  private func dotted(_ address: IPv4Address) -> String {
    address.rawValue.map { String($0) }.joined(separator: ".")
  }

  private func finish(failure: String?, message: String?) {
    guard !done else { return }
    done = true
    browser.stateUpdateHandler = nil
    browser.browseResultsChangedHandler = nil
    browser.cancel()
    for connection in connections.values {
      connection.stateUpdateHandler = nil
      connection.cancel()
    }
    connections.removeAll()

    if let failure {
      promise.reject(failure, message ?? failure)
      return
    }
    let services: [[String: Any]] = order.compactMap { name in
      guard let found = addresses[name] else { return nil }
      return [
        "name": name,
        "addresses": [found.address],
        "port": found.port,
        "txt": records[name] ?? [:],
      ]
    }
    if services.isEmpty && denied {
      promise.reject("denied", "Whombat may not look on the local network.")
    } else if services.isEmpty && offline {
      promise.reject("unavailable", "There is no network to look on.")
    } else {
      promise.resolve(services)
    }
  }
}
