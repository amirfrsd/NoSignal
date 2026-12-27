import { Code, html, Note, Page, useEffect } from '/ui.js';

const REPO = 'https://github.com/amirfrsd/NoSignal';
const VERSION = '0.1.0';

const swiftUI = (url, key) => `import SwiftUI
import NoSignal

@main
struct MyApp: App {
    @UIApplicationDelegateAdaptor(NoSignalAppDelegate.self) var appDelegate

    init() {
        NoSignal.configure(
            serverURL: URL(string: "${url}")!,
            appKey: "${key}"
        )
        NoSignal.onOpen = { notification in
            print("Opened:", notification.title, notification.data)
        }
    }

    var body: some Scene {
        WindowGroup { ContentView() }
    }
}`;

const uiKit = (url, key) => `import UIKit
import NoSignal

@main
class AppDelegate: NoSignalAppDelegate {
    override func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
    ) -> Bool {
        NoSignal.configure(
            serverURL: URL(string: "${url}")!,
            appKey: "${key}"
        )
        NoSignal.onOpen = { notification in
            print("Opened:", notification.title, notification.data)
        }
        return true
    }
}`;

const ASK = `Button("Turn on notifications") {
    Task { try? await NoSignal.requestPermission() }
}`;

const PEOPLE = `// After sign-in. Use the same ID your backend uses.
NoSignal.identify(userID: "42")

// Tags let you send to groups.
NoSignal.setTags(["plan": "pro", "city": "Berlin"])
NoSignal.removeTags(["city"])

// A switch inside your app, separate from the iOS permission.
NoSignal.setSubscribed(false)

// After sign-out.
NoSignal.logout()`;

const PODS = `target 'MyApp' do
  pod 'NoSignal', :git => '${REPO}.git', :tag => '${VERSION}'
end

# For images and delivery reports
target 'NotificationService' do
  pod 'NoSignalExtension', :git => '${REPO}.git', :tag => '${VERSION}'
end`;

const EXTENSION = `import NoSignalExtension

class NotificationService: NoSignalNotificationService {}`;

const FORWARD = `func userNotificationCenter(
    _ center: UNUserNotificationCenter,
    didReceive response: UNNotificationResponse,
    withCompletionHandler completionHandler: @escaping () -> Void
) {
    if !NoSignal.handleOpen(response) {
        // Not from NoSignal: handle it yourself.
    }
    completionHandler()
}`;

const curl = (url) => `curl ${url}/v1/notifications \\
  -H "Authorization: Bearer $NOSIGNAL_SECRET_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "audience": { "userIds": ["42"] },
    "message": {
      "title": "Your order has shipped",
      "body": "It should arrive on Friday.",
      "data": { "orderId": 1234 }
    }
  }'`;

const node = (url) => `const response = await fetch('${url}/v1/notifications', {
  method: 'POST',
  headers: {
    Authorization: \`Bearer \${process.env.NOSIGNAL_SECRET_KEY}\`,
    'Content-Type': 'application/json',
    'Idempotency-Key': 'order-1234-shipped', // optional: a retry won't send twice
  },
  body: JSON.stringify({
    audience: { tags: { plan: 'pro' } },
    message: { title: 'Hello', body: 'Sent from my backend' },
    scheduledAt: '2027-01-31T09:00:00Z', // optional
  }),
});
const { id } = await response.json();`;

const HASH = `import { createHmac } from 'node:crypto';

const userHash = createHmac('sha256', process.env.NOSIGNAL_IDENTITY_SECRET)
  .update(userId)
  .digest('hex');`;

const FIELDS = [
  ['title', 'The text on top.'], ['subtitle', 'A second line under the title.'], ['body', 'The message itself.'], ['image', 'An https:// address. Needs the notification extension.'], ['sound', '“default”, or a sound file in your app. Left out, it is silent.'],
  ['badge', 'Number on the app icon. 0 removes it.'], ['data', 'Your own fields, as an object.'], ['silent', 'true wakes the app in the background and shows nothing.'],
  ['threadId', 'Notifications with the same value are grouped.'], ['category', 'Shows the buttons your app defined for it.'], ['interruptionLevel', 'passive, active, time-sensitive or critical.'],
  ['relevanceScore', '0 to 1, for the notification summary.'], ['collapseId', 'Replaces an earlier notification with the same value.'], ['priority', '10, 5 or 1.'],
  ['expiresIn', 'Seconds Apple keeps trying if the device is offline.'], ['payload', 'A complete payload of your own, with an “aps” object. Replaces title through relevanceScore.'],
];

const PARTS = [
  ['apple', 'Get a key from Apple'], ['xcode', 'Prepare Xcode'], ['install', 'Install the SDK'], ['code', 'Add the code'], ['users', 'Users and tags'], ['images', 'Images and delivery reports'],
  ['backend', 'Send from your backend'], ['identity', 'Identity verification'], ['online', 'Put the panel online'], ['trouble', 'Troubleshooting'],
];

export function Guide({ app, link, status, query }) {
  const url = status.publicUrl;
  const local = url.startsWith('http://');
  const bundle = app.ios.bundleId ?? 'your bundle ID';
  const jump = (id) => document.getElementById(id)?.scrollIntoView();
  useEffect(() => { if (query.get('part')) jump(query.get('part')); }, []);
  const Part = ({ id, children }) => html`<section id=${id}><h2>${PARTS.find((p) => p[0] === id)[1]}</h2>${children}</section>`;

  return html`<${Page} title="Setup guide"><div class="guide">
    <nav class="toc" aria-label="On this page">${PARTS.map(([id, title]) => html`<button key=${id} onClick=${() => jump(id)}>${title}</button>`)}</nav>
    <div>
    <p>The code below already contains the address and public key of ${app.name}. You need a paid Apple Developer account.</p>
    ${local && html`<${Note} tone="warn">This panel runs on ${url}, which a phone cannot reach. <button class="link" onClick=${() => jump('online')}>Put it online</button> before you ship the app.<//><br />`}

    ${Part({ id: 'apple', children: html`
      <p>Apple only accepts notifications from servers it can recognise. A <code>.p8</code> key is the easy way: it never expires and works for all your apps.</p>
      <ol>
        <li>Open <a href="https://developer.apple.com/account/resources/authkeys/list" target="_blank" rel="noreferrer">Keys in your Apple Developer account</a> and press the plus button.</li>
        <li>Give it a name and switch on <strong>Apple Push Notifications service (APNs)</strong>. If you see a Configure button, choose <strong>Sandbox & Production</strong>.</li>
        <li>Continue, register and download the file. Apple lets you download it only once, so keep a copy somewhere safe.</li>
        <li>Upload it in <a href=${link('settings')}>Settings</a>. The Team ID is in your Apple account under Membership details.</li>
        <li>Press <strong>Check with Apple</strong>.</li>
      </ol>
      <details><summary>Use a .p12 certificate instead</summary>
        <p>A certificate works for one app and expires after about a year.</p>
        <ol>
          <li>In Keychain Access on a Mac, open Certificate Assistant, then Request a Certificate From a Certificate Authority. Enter your email and choose Saved to disk.</li>
          <li>Open <a href="https://developer.apple.com/account/resources/certificates/list" target="_blank" rel="noreferrer">Certificates</a>, press plus, and choose <strong>Apple Push Notification service SSL (Sandbox & Production)</strong>.</li>
          <li>Choose the App ID ${bundle}, upload the request file, and download the certificate.</li>
          <li>Double-click it. In Keychain Access, find it under My Certificates. It must have an arrow with a private key under it.</li>
          <li>Right-click the certificate, choose Export, save it as <code>.p12</code> and set a password. Upload it in <a href=${link('settings')}>Settings</a>.</li>
        </ol></details>` })}

    ${Part({ id: 'xcode', children: html`<ol>
        <li>Select your app target and open <strong>Signing & Capabilities</strong>. The bundle ID there must be ${app.ios.bundleId ? html`<code>${bundle}</code>` : html`the one you save in <a href=${link('settings')}>Settings</a>`}.</li>
        <li>Press <strong>+ Capability</strong> and add <strong>Push Notifications</strong>.</li>
        <li>For silent notifications, also add <strong>Background Modes</strong> and tick <strong>Remote notifications</strong>.</li>
      </ol>` })}

    ${Part({ id: 'install', children: html`
      <h3>Swift Package Manager</h3>
      <p>In Xcode, choose File, Add Package Dependencies, and paste this address. Add the <strong>NoSignal</strong> product to your app target.</p>
      <${Code}>${REPO}<//>
      <h3>CocoaPods</h3>
      <p>The public CocoaPods registry is read-only, so the pod comes straight from GitHub. Add this to your Podfile and run <code>pod install</code>.</p>
      <${Code}>${PODS}<//>
      <p>iOS 15 or later.</p>` })}

    ${Part({ id: 'code', children: html`
      <p>For a SwiftUI app:</p><${Code}>${swiftUI(url, app.publicKey)}<//>
      <details><summary>UIKit app</summary><${Code}>${uiKit(url, app.publicKey)}<//></details>
      <p>iOS shows its permission question only once, so ask when the user can see why. For example:</p><${Code}>${ASK}<//>
      <p>Run the app on an iPhone. It appears under <a href=${link('devices')}>Devices</a> within a few seconds, where you can send it a test.</p>
      <details><summary>Your app already handles notifications</summary>
        <p>NoSignal leaves an existing notification delegate in place. Pass opened notifications on to it:</p><${Code}>${FORWARD}<//>
        <p>If you don't use <code>NoSignalAppDelegate</code>, also call <code>NoSignal.didRegister(deviceToken:)</code> from your app delegate.</p></details>` })}

    ${Part({ id: 'users', children: html`<${Code}>${PEOPLE}<//><p>All of it is kept on the phone and sent again later if there is no connection.</p>` })}

    ${Part({ id: 'images', children: html`
      <p>A small extension shows images and tells this panel when a phone has received a notification. Apple does not report that itself, so without the extension the delivered count only includes notifications that were opened.</p>
      <ol>
        <li>In Xcode, choose File, New, Target, <strong>Notification Service Extension</strong>. Name it NotificationService.</li>
        <li>Set its minimum iOS version to the same as your app's.</li>
        <li>Add the <strong>NoSignalExtension</strong> product to this new target.</li>
        <li>Replace everything in NotificationService.swift with this:</li>
      </ol><${Code}>${EXTENSION}<//>
      <p>JPEG, PNG, GIF, HEIC and WebP work. Keep them small: iOS gives the download about 30 seconds.</p>` })}

    ${Part({ id: 'backend', children: html`
      <p>Create a <strong>secret server key</strong> in <a href=${link('settings')}>Settings</a> and keep it on your backend. The public key in your app cannot send.</p>
      <${Code}>${curl(url)}<//>
      <details><summary>Node.js, with scheduling</summary><${Code}>${node(url)}<//></details>
      <h3>Audience</h3>
      <p>Use one of these. Add <code>"environment": "sandbox"</code> or <code>"production"</code> to narrow it down.</p>
      <${Code}>${'{ "all": true }\n{ "userIds": ["42", "43"] }\n{ "tags": { "plan": "pro" } }\n{ "deviceIds": ["..."] }'}<//>
      <h3>Message</h3>
      <div class="table"><table><tbody>${FIELDS.map(([name, about]) => html`<tr key=${name}><td><code>${name}</code></td><td>${about}</td></tr>`)}</tbody></table></div>
      <h3>Other requests</h3>
      <div class="table"><table><tbody>
        <tr><td><code>GET /v1/notifications/ID</code></td><td>Status and counts.</td></tr>
        <tr><td><code>POST /v1/notifications/ID/cancel</code></td><td>Cancels a scheduled one.</td></tr>
        <tr><td><code>DELETE /v1/users/USER_ID</code></td><td>Deletes a user's devices, for example when they delete their account.</td></tr>
      </tbody></table></div>` })}

    ${Part({ id: 'identity', children: html`
      <p>The public key can be extracted from your app. Someone could then register their own phone as user 42 and receive that user's notifications. If yours contain anything private, turn this on.</p>
      <ol>
        <li>Create an identity secret in <a href=${link('settings')}>Settings</a> and store it on your backend.</li>
        <li>When a user signs in, have your backend sign their ID and send the result to the app:</li>
      </ol><${Code}>${HASH}<//>
      <ol start="3"><li>Pass it along in the app:</li></ol><${Code}>${'NoSignal.identify(userID: user.id, userHash: user.pushHash)'}<//>
      <ol start="4"><li>Once everyone has that version of your app, switch on <strong>Require identity verification</strong>. Devices without a valid signature are refused from then on.</li></ol>` })}

    ${Part({ id: 'online', children: html`
      <p>You need a server with Docker and a domain name that points to it. Ports 80 and 443 must be open.</p>
      <${Code}>${`git clone ${REPO}.git\ncd NoSignal\necho "DOMAIN=push.example.com" > .env\ndocker compose up -d\ndocker compose logs nosignal`}<//>
      <p>The last command shows the setup code for the owner account. The HTTPS certificate is requested and renewed automatically. Backups and updates are covered in the <a href=${REPO} target="_blank" rel="noreferrer">README</a>.</p>` })}

    ${Part({ id: 'trouble', children: html`
      <h3>The device doesn't appear</h3>
      <ul><li>Open Console in Xcode and look for lines from NoSignal. The server's answer is written there.</li>
        <li>Check that the Push Notifications capability is on.</li>
        <li>The phone must be able to open <code>${url}</code>. Try it in Safari on the phone.</li>
        <li>The bundle ID in Xcode and in Settings must be the same.</li></ul>
      <h3>It says sent, but nothing shows up</h3>
      <ul><li>On the phone, check Settings, Notifications, your app, and that no Focus is on.</li>
        <li>Look at the device's page here. If the permission is “Not asked yet”, your app has not called <code>requestPermission</code>.</li>
        <li>Silent notifications show nothing. iOS also delays or skips them to save battery.</li></ul>
      <h3>BadDeviceToken, or it fails for some devices only</h3>
      <p>Usually a mix-up between Sandbox and Production. Builds run from Xcode use Sandbox. TestFlight and App Store builds use Production. The SDK detects this itself, so check that your key or certificate covers both.</p>
      <h3>The image is missing</h3>
      <p>The address must start with https and open without signing in. Check that the extension's minimum iOS version is not newer than the phone's.</p>` })}
    </div></div><//>`;
}
