import UIKit
import UserNotifications
import os

enum Log {
    static let sdk = Logger(subsystem: "NoSignal", category: "sdk")
}

/// What this device should look like on the server. The whole state is sent every time,
/// so a lost request never leaves the server with a half-applied change.
struct DeviceState: Codable, Equatable {
    var installationID = UUID().uuidString.lowercased()
    /// Detects a backup restored onto another phone, which must not share this installation ID.
    var vendorID: String?
    var token: String?
    var userID: String?
    var userHash: String?
    var tags: [String: String] = [:]
    var subscribed = true
    var pendingOpens: [String] = []
}

struct Store {
    let defaults: UserDefaults
    private let key = "app.nosignal.state"

    init(defaults: UserDefaults) { self.defaults = defaults }

    func load(vendorID: String?) -> DeviceState {
        var state = defaults.data(forKey: key).flatMap { try? JSONDecoder().decode(DeviceState.self, from: $0) } ?? DeviceState()
        if let vendorID {
            if let old = state.vendorID, old != vendorID {
                state.installationID = UUID().uuidString.lowercased()
                state.token = nil
            }
            state.vendorID = vendorID
        }
        save(state)
        return state
    }

    func save(_ state: DeviceState) {
        defaults.set(try? JSONEncoder().encode(state), forKey: key)
    }
}

struct Registration: Encodable, Equatable {
    var platform = "ios"
    var token: String
    var environment: String
    var bundleId: String
    var permission: String
    var subscribed: Bool
    var userId: String?
    var userHash: String?
    var tags: [String: String]
    var model: String
    var osVersion: String
    var appVersion: String?
    var sdkVersion: String
    var locale: String
    var timezone: String
}

@MainActor
final class Client {
    private let api: API
    private let store: Store
    private let retryDelays: [TimeInterval]
    private let permission: () async -> String
    private var task: Task<Void, Never>?
    private var isDirty = false
    private var lastSent: (registration: Registration, at: Date)?

    // Loaded on first use rather than at launch: iOS can prepare an app before
    // the phone is first unlocked, when saved settings can't be read yet.
    private(set) lazy var state = store.load(vendorID: UIDevice.current.identifierForVendor?.uuidString)

    init(api: API, store: Store, retryDelays: [TimeInterval] = [2, 10, 60], permission: @escaping () async -> String = Client.systemPermission) {
        self.api = api
        self.store = store
        self.retryDelays = retryDelays
        self.permission = permission
    }

    func update(_ change: (inout DeviceState) -> Void) {
        let before = state
        change(&state)
        if state != before { store.save(state) }
        sync()
    }

    func recordOpen(_ deliveryID: String) {
        update {
            // Bounded, in case the server is unreachable for a long time.
            $0.pendingOpens = ($0.pendingOpens + [deliveryID]).suffix(50)
        }
    }

    /// Sends anything the server doesn't know yet. Safe to call often.
    func sync() {
        isDirty = true
        guard task == nil else { return }
        task = Task {
            let background = BackgroundTime()
            defer { background.end() }
            var retries = retryDelays[...]
            while isDirty {
                isDirty = false
                // Groups calls made together, such as identify followed by setTags.
                try? await Task.sleep(nanoseconds: 200_000_000)
                if await push() == .retry {
                    // Out of retries: the next time the app opens starts over.
                    guard let delay = retries.popFirst() else { break }
                    try? await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000))
                    isDirty = true
                }
            }
            task = nil
        }
    }

    private func push() async -> API.Outcome {
        if let token = state.token {
            let registration = await registration(token: token)
            let isFresh = lastSent.map { $0.registration == registration && Date().timeIntervalSince($0.at) < 3600 } ?? false
            if !isFresh {
                let outcome = await api.send("PUT", "v1/devices/\(state.installationID)", body: registration)
                if outcome == .retry { return .retry }
                if outcome == .done { lastSent = (registration, Date()) }
            }
        }
        for id in state.pendingOpens {
            if await api.send("POST", "v1/opens", body: ["deliveryId": id]) == .retry { return .retry }
            state.pendingOpens.removeAll { $0 == id }
            store.save(state)
        }
        return .done
    }

    private func registration(token: String) async -> Registration {
        let permission = await permission()
        return Registration(
            token: token,
            environment: PushEnvironment.current,
            bundleId: Bundle.main.bundleIdentifier ?? "",
            permission: permission,
            subscribed: state.subscribed,
            userId: state.userID,
            userHash: state.userHash,
            tags: state.tags,
            model: Self.model,
            osVersion: UIDevice.current.systemVersion,
            appVersion: Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String,
            sdkVersion: NoSignal.sdkVersion,
            locale: Locale.preferredLanguages.first ?? Locale.current.identifier,
            timezone: TimeZone.current.identifier
        )
    }

    static func systemPermission() async -> String {
        switch await UNUserNotificationCenter.current().notificationSettings().authorizationStatus {
        case .authorized, .ephemeral: return "granted"
        case .provisional: return "provisional"
        case .denied: return "denied"
        default: return "undecided"
        }
    }

    /// For example "iPhone17,1".
    static let model: String = {
        if let simulated = ProcessInfo.processInfo.environment["SIMULATOR_MODEL_IDENTIFIER"] { return "\(simulated) (Simulator)" }
        var info = utsname()
        uname(&info)
        return withUnsafeBytes(of: &info.machine) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) }
    }()
}

/// Asks iOS for a little time to finish a request if the user leaves the app.
@MainActor
private final class BackgroundTime {
    private var id = UIBackgroundTaskIdentifier.invalid

    init() {
        // iOS ends apps that don't give the time back when asked.
        id = UIApplication.shared.beginBackgroundTask(withName: "NoSignal") { [weak self] in
            MainActor.assumeIsolated { self?.end() }
        }
    }

    func end() {
        guard id != .invalid else { return }
        UIApplication.shared.endBackgroundTask(id)
        id = .invalid
    }
}

/// Apple has separate Sandbox and Production push servers, and a token only works on its own one.
enum PushEnvironment {
    static let current: String = {
        #if targetEnvironment(simulator)
        return "sandbox"
        #else
        // App Store and TestFlight builds have no embedded profile, and always use Production.
        guard let url = Bundle.main.url(forResource: "embedded", withExtension: "mobileprovision"),
              let data = try? Data(contentsOf: url) else { return "production" }
        return from(profile: data)
        #endif
    }()

    /// A profile is a signed file with a plain property list inside.
    static func from(profile: Data) -> String {
        guard let start = profile.range(of: Data("<?xml".utf8)),
              let end = profile.range(of: Data("</plist>".utf8), in: start.lowerBound..<profile.endIndex),
              let plist = try? PropertyListSerialization.propertyList(from: profile[start.lowerBound..<end.upperBound], format: nil) as? [String: Any],
              let entitlements = plist["Entitlements"] as? [String: Any],
              entitlements["aps-environment"] as? String == "development" else { return "production" }
        return "sandbox"
    }
}
