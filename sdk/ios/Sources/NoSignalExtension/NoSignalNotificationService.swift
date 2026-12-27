import UserNotifications

/// Downloads and attaches the image of a notification.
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
    private var download: URLSessionDownloadTask?

    open override func didReceive(_ request: UNNotificationRequest, withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void) {
        guard let content = request.content.mutableCopy() as? UNMutableNotificationContent,
              let info = content.userInfo["nosignal"] as? [String: Any],
              let url = (info["image"] as? String).flatMap(URL.init(string:)), url.scheme == "https" else {
            return contentHandler(request.content)
        }
        self.contentHandler = contentHandler
        self.content = content
        download = URLSession.shared.downloadTask(with: url) { [self] file, response, _ in
            if let file, (response as? HTTPURLResponse)?.statusCode == 200,
               let attachment = Self.attachment(file: file, mimeType: response?.mimeType) {
                content.attachments = [attachment]
            }
            finish()
        }
        download?.resume()
    }

    /// iOS allows about 30 seconds. Better to show the text without the image than nothing.
    open override func serviceExtensionTimeWillExpire() {
        download?.cancel()
        finish()
    }

    private func finish() {
        lock.lock()
        let handler = contentHandler
        contentHandler = nil
        lock.unlock()
        if let handler, let content { handler(content) }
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
