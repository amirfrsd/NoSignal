import XCTest
@testable import NoSignal

/// Answers the SDK's requests inside the test process.
final class FakeServer: URLProtocol {
    struct Call { let method: String; let path: String; let key: String?; let body: [String: Any] }
    static var calls: [Call] = []
    static var answer: (Call) -> Int = { _ in 200 }

    static var api: API {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [FakeServer.self]
        return API(serverURL: URL(string: "https://push.example.com/base")!, appKey: "nsp_test", session: URLSession(configuration: configuration))
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        var data = Data()
        if let stream = request.httpBodyStream {
            stream.open()
            var buffer = [UInt8](repeating: 0, count: 4096)
            while case let count = stream.read(&buffer, maxLength: buffer.count), count > 0 { data.append(buffer, count: count) }
        }
        let body = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
        let call = Call(method: request.httpMethod!, path: request.url!.path, key: request.value(forHTTPHeaderField: "Authorization"), body: body)
        let status = DispatchQueue.main.sync {
            Self.calls.append(call)
            return Self.answer(call)
        }
        // These must all come from this thread, or the response can arrive after the data.
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data("{}".utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
}

@MainActor
final class NoSignalTests: XCTestCase {
    var defaults: UserDefaults!

    override func setUp() async throws {
        defaults = UserDefaults(suiteName: UUID().uuidString)
        FakeServer.calls = []
        FakeServer.answer = { _ in 200 }
    }

    func makeClient() -> Client { Client(api: FakeServer.api, store: Store(defaults: defaults), retryDelays: [0.05, 0.05], permission: { "granted" }) }

    func waitForCalls(_ count: Int) async throws {
        for _ in 0..<200 where FakeServer.calls.count < count { try await Task.sleep(nanoseconds: 20_000_000) }
        try await Task.sleep(nanoseconds: 300_000_000)
        XCTAssertEqual(FakeServer.calls.count, count)
    }

    func testGroupsChangesIntoOneRequest() async throws {
        let client = makeClient()
        client.update { $0.userID = "42" }
        client.update { $0.tags = ["plan": "pro"] }
        client.update { $0.token = "abcd" }
        try await waitForCalls(1)
        let call = FakeServer.calls[0]
        XCTAssertEqual(call.method, "PUT")
        XCTAssertEqual(call.path, "/base/v1/devices/\(client.state.installationID)")
        XCTAssertEqual(call.key, "Bearer nsp_test")
        XCTAssertEqual(call.body["userId"] as? String, "42")
        XCTAssertEqual(call.body["tags"] as? [String: String], ["plan": "pro"])
        XCTAssertEqual(call.body["environment"] as? String, PushEnvironment.current)
        XCTAssertEqual(call.body["permission"] as? String, "granted")
    }

    func testSendsNothingWithoutATokenOrWithoutChanges() async throws {
        let client = makeClient()
        client.update { $0.userID = "42" }
        try await Task.sleep(nanoseconds: 400_000_000)
        XCTAssertTrue(FakeServer.calls.isEmpty)
        client.update { $0.token = "abcd" }
        try await waitForCalls(1)
        client.sync()
        try await waitForCalls(1)
    }

    func testRetriesServerErrorsButNotRefusals() async throws {
        FakeServer.answer = { _ in FakeServer.calls.count < 3 ? 503 : 200 }
        makeClient().update { $0.token = "abcd" }
        try await waitForCalls(3)
        FakeServer.calls = []
        FakeServer.answer = { _ in 401 }
        makeClient().update { $0.token = "abce" }
        try await waitForCalls(1)
    }

    func testOpensSurviveARestart() async throws {
        FakeServer.answer = { _ in 500 }
        makeClient().recordOpen("delivery-1")
        try await waitForCalls(3)
        FakeServer.answer = { _ in 200 }
        FakeServer.calls = []
        let relaunched = makeClient()
        relaunched.sync()
        try await waitForCalls(1)
        XCTAssertEqual(FakeServer.calls[0].path, "/base/v1/opens")
        XCTAssertEqual(FakeServer.calls[0].body["deliveryId"] as? String, "delivery-1")
        XCTAssertTrue(relaunched.state.pendingOpens.isEmpty)
    }

    func testKeepsItsIDExceptOnAnotherPhone() {
        let store = Store(defaults: defaults)
        let first = store.load(vendorID: "phone-a")
        XCTAssertEqual(store.load(vendorID: "phone-a").installationID, first.installationID)
        XCTAssertEqual(store.load(vendorID: nil).installationID, first.installationID)
        XCTAssertNotEqual(store.load(vendorID: "phone-b").installationID, first.installationID)
    }

    func testReadsTheEnvironmentFromAProfile() {
        func profile(_ value: String) -> Data {
            Data([0x30, 0x82, 0xFF]) + Data("<?xml version=\"1.0\"?><plist version=\"1.0\"><dict><key>Entitlements</key><dict><key>aps-environment</key><string>\(value)</string></dict></dict></plist>".utf8) + Data([0xFF, 0x00])
        }
        XCTAssertEqual(PushEnvironment.from(profile: profile("development")), "sandbox")
        XCTAssertEqual(PushEnvironment.from(profile: profile("production")), "production")
        XCTAssertEqual(PushEnvironment.from(profile: Data("junk".utf8)), "production")
    }

    func testAnOpenBeforeTheHandlerIsSetIsNotLost() {
        let info: [AnyHashable: Any] = ["aps": ["alert": "x"], "nosignal": ["id": "d1"], "orderId": 7]
        NoSignal.deliver(OpenedNotification(title: "Hi", body: "", userInfo: info, action: nil))
        var received: [OpenedNotification] = []
        NoSignal.onOpen = { received.append($0) }
        XCTAssertEqual(received.count, 1)
        XCTAssertEqual(received[0].deliveryID, "d1")
        XCTAssertEqual(received[0].data.keys.sorted(), ["orderId"])
        NoSignal.onOpen = nil
    }
}
