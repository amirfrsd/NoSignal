import UIKit
import UserNotifications

/// Push notifications from your own NoSignal server.
///
/// ```swift
/// NoSignal.configure(serverURL: URL(string: "https://push.example.com")!, appKey: "nsp_...")
/// try await NoSignal.requestPermission()
/// NoSignal.identify(userID: "42")
/// ```
@MainActor
public enum NoSignal {
    public static let sdkVersion = "0.1.0"

    static var client: Client?
    private static let notificationDelegate = NotificationDelegate()
    private static var unhandledOpens: [OpenedNotification] = []

    // MARK: Setup

    /// Call once, as early as possible: in your `App`'s `init`, or in
    /// `application(_:didFinishLaunchingWithOptions:)`. Later than that, a tap that launches the app can be missed.
    ///
    /// - Parameters:
    ///   - serverURL: The address of your NoSignal panel.
    ///   - appKey: The public app key from the panel. It starts with `nsp_`.
    public static func configure(serverURL: URL, appKey: String) {
        guard client == nil else {
            return Log.sdk.error("NoSignal.configure was called more than once. Only the first call counts.")
        }
        if appKey.hasPrefix("nss_") {
            assertionFailure("This is the secret server key. Never put it in an app. Use the public app key, which starts with nsp_.")
            return Log.sdk.fault("NoSignal is off: the secret server key was used instead of the public app key.")
        }
        client = Client(api: API(serverURL: serverURL, appKey: appKey), store: Store(defaults: .standard))

        let center = UNUserNotificationCenter.current()
        if center.delegate == nil {
            center.delegate = notificationDelegate
        } else {
            Log.sdk.info("Your app already has a notification delegate. Call NoSignal.handleOpen(_:) from its didReceive method.")
        }
        NotificationCenter.default.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { client?.sync() }
        }
        // Next turn of the run loop: UIApplication doesn't exist yet while a SwiftUI App is initializing.
        DispatchQueue.main.async {
            UIApplication.shared.registerForRemoteNotifications()
        }
    }

    /// Shows the system's permission question the first time it is called.
    /// - Returns: Whether notifications are allowed.
    @discardableResult
    public static func requestPermission(options: UNAuthorizationOptions = [.alert, .badge, .sound]) async throws -> Bool {
        let granted = try await UNUserNotificationCenter.current().requestAuthorization(options: options)
        client?.sync()
        return granted
    }

    // MARK: The user

    /// Links this device to a user in your app, so you can send to them by ID.
    /// - Parameter userHash: Only needed if "Require identity verification" is on in the panel. Your backend creates it.
    public static func identify(userID: String, userHash: String? = nil) {
        update {
            $0.userID = userID
            $0.userHash = userHash
        }
    }

    /// Call when the user signs out. The device stops receiving that user's notifications and its tags are cleared.
    public static func logout() {
        update {
            $0.userID = nil
            $0.userHash = nil
            $0.tags = [:]
        }
    }

    /// Adds or changes tags. Tags let you send to groups, such as everyone with `plan = pro`.
    public static func setTags(_ tags: [String: String]) {
        update { $0.tags.merge(tags) { _, new in new } }
    }

    public static func removeTags(_ names: [String]) {
        update { state in names.forEach { state.tags[$0] = nil } }
    }

    /// Lets the user opt out inside your app without changing the system permission.
    public static func setSubscribed(_ subscribed: Bool) {
        update { $0.subscribed = subscribed }
    }

    public static var isSubscribed: Bool { client?.state.subscribed ?? true }

    private static func update(_ change: (inout DeviceState) -> Void) {
        guard let client else { return Log.sdk.error("Call NoSignal.configure first.") }
        client.update(change)
    }

    // MARK: Receiving

    /// Called when the user taps a notification, including the tap that launched the app.
    public static var onOpen: ((OpenedNotification) -> Void)? {
        didSet {
            guard let onOpen else { return }
            let waiting = unhandledOpens
            unhandledOpens = []
            waiting.forEach(onOpen)
        }
    }

    /// How notifications appear while your app is on screen. Use `[]` to hide them.
    public static var foregroundPresentation: UNNotificationPresentationOptions = [.banner, .list, .sound, .badge]

    /// Removes the number on the app icon.
    public static func clearBadge() {
        if #available(iOS 16, *) {
            UNUserNotificationCenter.current().setBadgeCount(0)
        } else {
            UIApplication.shared.applicationIconBadgeNumber = 0
        }
    }

    // MARK: Forwarding from your app delegate

    /// Pass on the token from `application(_:didRegisterForRemoteNotificationsWithDeviceToken:)`.
    /// `NoSignalAppDelegate` does this for you.
    public static func didRegister(deviceToken: Data) {
        update { $0.token = deviceToken.map { String(format: "%02x", $0) }.joined() }
    }

    /// Pass on the error from `application(_:didFailToRegisterForRemoteNotificationsWithError:)`.
    public static func didFailToRegister(error: Error) {
        Log.sdk.error("Apple did not give this device a push token: \(error.localizedDescription, privacy: .public). Check that the Push Notifications capability is on.")
    }

    /// Only needed if your app has its own `UNUserNotificationCenterDelegate`: call it from `didReceive`.
    /// - Returns: `false` if the notification did not come from NoSignal.
    @discardableResult
    public nonisolated static func handleOpen(_ response: UNNotificationResponse) -> Bool {
        let opened = OpenedNotification(response: response)
        guard let deliveryID = opened.deliveryID else { return false }
        guard response.actionIdentifier != UNNotificationDismissActionIdentifier else { return true }
        onMain {
            client?.recordOpen(deliveryID)
            deliver(opened)
        }
        return true
    }

    /// Apps can receive the system's callbacks on another thread, so this can't assume the main one.
    private nonisolated static func onMain(_ work: @escaping @MainActor @Sendable () -> Void) {
        if Thread.isMainThread {
            MainActor.assumeIsolated(work)
        } else {
            DispatchQueue.main.async(execute: work)
        }
    }

    static func deliver(_ opened: OpenedNotification) {
        if let onOpen { onOpen(opened) } else { unhandledOpens.append(opened) }
    }
}

/// A notification the user tapped.
// Unchecked because of `data`: it holds only plain JSON values, which never change.
public struct OpenedNotification: @unchecked Sendable {
    public let title: String
    public let body: String
    /// The custom data you sent with the notification.
    public let data: [String: Any]
    /// Which button was tapped, or `nil` if it was the notification itself.
    public let action: String?
    let deliveryID: String?

    init(response: UNNotificationResponse) {
        let content = response.notification.request.content
        let action = response.actionIdentifier
        self.init(title: content.title, body: content.body, userInfo: content.userInfo,
                  action: action == UNNotificationDefaultActionIdentifier ? nil : action)
    }

    init(title: String, body: String, userInfo: [AnyHashable: Any], action: String?) {
        self.title = title
        self.body = body
        self.action = action
        deliveryID = (userInfo["nosignal"] as? [String: Any])?["id"] as? String
        var data: [String: Any] = [:]
        for case let (key as String, value) in userInfo where key != "aps" && key != "nosignal" { data[key] = value }
        self.data = data
    }
}

/// Passes the push token to NoSignal. In a SwiftUI app, this is all you need:
///
/// ```swift
/// @UIApplicationDelegateAdaptor(NoSignalAppDelegate.self) var appDelegate
/// ```
open class NoSignalAppDelegate: UIResponder, UIApplicationDelegate {
    /// Does nothing by itself. It is here so a subclass can override it.
    open func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        true
    }

    open func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        NoSignal.didRegister(deviceToken: deviceToken)
    }

    open func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        NoSignal.didFailToRegister(error: error)
    }
}

private final class NotificationDelegate: NSObject, UNUserNotificationCenterDelegate {
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        // The system calls these on the main thread.
        completionHandler(MainActor.assumeIsolated { NoSignal.foregroundPresentation })
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                withCompletionHandler completionHandler: @escaping () -> Void) {
        NoSignal.handleOpen(response)
        completionHandler()
    }
}
