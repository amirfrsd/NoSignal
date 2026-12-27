import SwiftUI
import NoSignal

// Copy both from your panel: the setup guide shows them.
private let serverURL = URL(string: "https://push.example.com")!
private let appKey = "nsp_your_public_app_key"

@main
struct ExampleApp: App {
    @UIApplicationDelegateAdaptor(NoSignalAppDelegate.self) var appDelegate

    init() {
        NoSignal.configure(serverURL: serverURL, appKey: appKey)
        NoSignal.onOpen = { Opened.shared.add($0) }
    }

    var body: some Scene {
        WindowGroup { ContentView() }
    }
}

@MainActor
final class Opened: ObservableObject {
    static let shared = Opened()
    @Published private(set) var list: [String] = []

    func add(_ notification: OpenedNotification) {
        list.insert("\(notification.title) \(notification.data)", at: 0)
    }
}
