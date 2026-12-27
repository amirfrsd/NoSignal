import UserNotifications

/// Shows the image of a notification, and tells your server that the phone received it.
///
/// Add a Notification Service Extension target to your app and replace its class with:
///
/// ```swift
/// import NoSignalExtension
/// class NotificationService: NoSignalNotificationService {}
/// ```
open class NoSignalNotificationService: UNNotificationServiceExtension {
    private let lock = NSLock()
    private var contentHandler: ((UNNotificationContent) -> Void)?
    private var content: UNMutableNotificationContent?
    private var tasks: [URLSessionTask] = []

    open override func didReceive(_ request: UNNotificationRequest, withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void) {
        guard let content = request.content.mutableCopy() as? UNMutableNotificationContent,
              let info = content.userInfo["nosignal"] as? [String: Any] else {
            return contentHandler(request.content)
        }
        self.contentHandler = contentHandler
        self.content = content

        // Both run at once. iOS may stop the extension as soon as the notification shows, so wait for both.
        let work = DispatchGroup()
        if let receipt = Self.receipt(info) {
            work.enter()
            tasks.append(URLSession.shared.dataTask(with: receipt) { _, _, _ in work.leave() })
        }
        if let url = Self.url(info["image"]) {
            work.enter()
            tasks.append(URLSession.shared.downloadTask(with: url) { file, response, _ in
                if let file, (response as? HTTPURLResponse)?.statusCode == 200,
                   let attachment = Self.attachment(file: file, mimeType: response?.mimeType) {
                    content.attachments = [attachment]
                }
                work.leave()
            })
        }
        tasks.forEach { $0.resume() }
        work.notify(queue: .global()) { [self] in finish() }
    }

    /// iOS allows about 30 seconds. Better to show the text without the image than nothing.
    open override func serviceExtensionTimeWillExpire() {
        tasks.forEach { $0.cancel() }
        finish()
    }

    private func finish() {
        lock.lock()
        let handler = contentHandler
        contentHandler = nil
        lock.unlock()
        if let handler, let content { handler(content) }
    }

    private static func url(_ value: Any?) -> URL? {
        guard let url = (value as? String).flatMap(URL.init(string:)), url.scheme == "https" else { return nil }
        return url
    }

    private static func receipt(_ info: [String: Any]) -> URLRequest? {
        guard let url = url(info["receipt"]), let id = info["id"] as? String else { return nil }
        // Short, so a slow server never holds the notification back for long.
        var request = URLRequest(url: url, timeoutInterval: 5)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try? JSONEncoder().encode(["deliveryId": id])
        return request
    }

    private static func attachment(file: URL, mimeType: String?) -> UNNotificationAttachment? {
        // iOS decides how to show the file by its extension, so the type has to be right.
        let types = ["image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/heic": "heic", "image/webp": "webp"]
        guard let fileExtension = mimeType.flatMap({ types[$0] }) else { return nil }
        let named = file.deletingLastPathComponent().appendingPathComponent("\(UUID().uuidString).\(fileExtension)")
        guard (try? FileManager.default.moveItem(at: file, to: named)) != nil else { return nil }
        return try? UNNotificationAttachment(identifier: "image", url: named)
    }
}
