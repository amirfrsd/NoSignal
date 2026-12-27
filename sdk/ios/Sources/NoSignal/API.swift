import Foundation

struct API: Sendable {
    enum Outcome { case done, refused, retry }

    private struct Failure: Decodable {
        struct Details: Decodable { let message: String }
        let error: Details
    }

    let serverURL: URL
    let appKey: String
    var session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 20
        return URLSession(configuration: configuration)
    }()

    func send(_ method: String, _ path: String, body: some Encodable) async -> Outcome {
        var request = URLRequest(url: serverURL.appendingPathComponent(path))
        request.httpMethod = method
        request.setValue("Bearer \(appKey)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        do {
            request.httpBody = try JSONEncoder().encode(body)
            let (data, response) = try await session.data(for: request)
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            if (200..<300).contains(status) { return .done }
            let message = (try? JSONDecoder().decode(Failure.self, from: data))?.error.message ?? "HTTP \(status)"
            Log.sdk.error("The NoSignal server refused a request: \(message, privacy: .public)")
            return status == 429 || status >= 500 || status == 0 ? .retry : .refused
        } catch {
            Log.sdk.error("Can't reach the NoSignal server: \(error.localizedDescription, privacy: .public)")
            return .retry
        }
    }
}
