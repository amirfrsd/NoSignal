import SwiftUI
import NoSignal

struct ContentView: View {
    @ObservedObject private var opened = Opened.shared
    @AppStorage("userID") private var userID = ""
    @State private var isPro = false
    @State private var isSubscribed = NoSignal.isSubscribed
    @State private var permission = ""

    var body: some View {
        NavigationView {
            Form {
                Section("Notifications") {
                    Button("Ask for permission") {
                        Task {
                            do {
                                permission = try await NoSignal.requestPermission() ? "Allowed" : "Not allowed"
                            } catch {
                                permission = error.localizedDescription
                            }
                        }
                    }
                    if !permission.isEmpty { Text(permission) }
                    Toggle("Receive notifications", isOn: $isSubscribed)
                        .onChange(of: isSubscribed) { NoSignal.setSubscribed($0) }
                }
                Section("User") {
                    TextField("User ID", text: $userID)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    Button("Sign in") { NoSignal.identify(userID: userID) }.disabled(userID.isEmpty)
                    Button("Sign out", role: .destructive) { NoSignal.logout() }
                    Toggle("Tag: plan = pro", isOn: $isPro)
                        .onChange(of: isPro) { NoSignal.setTags(["plan": $0 ? "pro" : "free"]) }
                }
                Section("Opened") {
                    if opened.list.isEmpty { Text("Tap a notification and it shows up here.").foregroundColor(.secondary) }
                    ForEach(Array(opened.list.enumerated()), id: \.offset) { Text($0.element) }
                }
            }
            .navigationTitle("NoSignal")
        }
        .navigationViewStyle(.stack)
    }
}
