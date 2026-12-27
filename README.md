# NoSignal

![NoSignal](docs/social-preview.png)

Push notifications for your iOS apps, sent from your own server. You get a web panel, an HTTP API and a Swift SDK. Devices, users and history stay in one SQLite file on your machine, and the only outside service involved is Apple's.

![Overview of an app](docs/screenshots/overview.png)

Android isn't supported yet. The database and API have room for it, but nothing sends to Firebase today.

## Install

You need a Linux server, a domain that points to it, and ports 80 and 443 open. Then run this on the server:

```sh
curl -fsSL https://raw.githubusercontent.com/amirfrsd/NoSignal/main/install.sh | bash
```

It asks for your domain, offers to install Docker if it's missing, starts everything and prints a setup code. Open the panel, type in the code and create your account. HTTPS certificates are handled by Caddy.

To try it on your own computer first, start Docker, run the same command and leave the domain empty. The panel will be at http://localhost:8080. Real phones can't reach that address, so you'll need a server for actual testing.

<details>
<summary>Install by hand</summary>

```sh
git clone https://github.com/amirfrsd/NoSignal.git
cd NoSignal
echo "DOMAIN=push.example.com" > .env
docker compose up -d
docker compose logs nosignal   # shows the setup code
```

</details>

## Add it to your app

In Xcode, go to File > Add Package Dependencies and paste `https://github.com/amirfrsd/NoSignal`. Then:

```swift
import SwiftUI
import NoSignal

@main
struct MyApp: App {
    @UIApplicationDelegateAdaptor(NoSignalAppDelegate.self) var appDelegate

    init() {
        NoSignal.configure(
            serverURL: URL(string: "https://push.example.com")!,
            appKey: "nsp_..."
        )
    }

    var body: some Scene {
        WindowGroup { ContentView() }
    }
}
```

Ask for permission when it makes sense in your app, and tell NoSignal who the user is:

```swift
try await NoSignal.requestPermission()
NoSignal.identify(userID: "42")
NoSignal.setTags(["plan": "pro"])
```

The setup guide inside the panel covers the rest: getting a `.p8` or `.p12` from Apple, UIKit, CocoaPods, images, and what to check when nothing arrives. Its code samples already have your address and key in them. There's also a small app in [`examples/ios`](examples/ios).

The SDK needs iOS 15 and has no dependencies.

## Send something

From the panel, or from your backend with the app's secret key:

```sh
curl https://push.example.com/v1/notifications \
  -H "Authorization: Bearer $NOSIGNAL_SECRET_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "audience": { "userIds": ["42"] },
    "message": { "title": "Your order has shipped", "data": { "orderId": 1234 } }
  }'
```

The audience can be everyone, a list of users or devices, or everyone with certain tags. Messages can be scheduled, silent, or a raw APNs payload you write yourself.

![Send page](docs/screenshots/send.png)

## About the numbers

![Stats page in dark mode](docs/screenshots/stats-dark.png)

*Sent* means Apple accepted the notification. Apple won't tell you whether it reached the phone, so NoSignal has the phone report back. That only works if you add the notification extension to your app, which is one line of code plus a target in Xcode. Without it, *delivered* only counts notifications somebody opened.

Phones that are off or offline don't report until they're back, and silent notifications never do.

## Sharing the panel

Under Team you can invite people and pick, for each app, whether they can view, send or manage it. View covers stats, history, users and devices. Manage adds settings and keys. Adding or deleting apps and inviting people stays with you.

An invitation is a link that works once and expires after 7 days. NoSignal doesn't send email, so you pass the link on yourself.

![Team page](docs/screenshots/team.png)

## Security

- Each app has two keys. The public one ships inside your app and can only register devices. The secret one can send, so keep it on your backend.
- Anyone can pull the public key out of an app and claim to be another user. If your notifications contain anything private, turn on identity verification in Settings, which makes your backend sign each user ID.
- Apple keys and certificates are encrypted before they're stored. The encryption key is in `master.key`, in the same volume as the database, so treat backups as secrets.
- The server won't start on a public address without HTTPS. Creating the owner account takes a code from the server's log.
- Turn on two-factor sign-in under Account.

## Looking after it

Run these in the install folder, `~/nosignal` unless you changed it.

Update by running the install command again. Your data and settings stay.

Back up:

```sh
docker compose stop nosignal
docker compose run --rm -T nosignal tar cz -C /data . > nosignal-backup.tar.gz
docker compose start nosignal
```

Restore, on a fresh install:

```sh
docker compose stop nosignal
docker compose run --rm -T nosignal tar xz -C /data < nosignal-backup.tar.gz
docker compose start nosignal
```

Lost your own password or authenticator (for anyone else, use New link on the Team page):

```sh
docker compose exec nosignal node src/reset-password.ts
```

History is kept for 90 days. Set `RETENTION_DAYS` in `.env` to change that.

## Working on the code

You need Node 26. There's no build step.

```sh
cd server
npm ci
npm run dev   # http://localhost:8080
npm test      # runs against a fake Apple server, no account needed
```

The server is in `server/src`, the panel in `server/public`, and the SDK in `sdk/ios`.

## License

[MIT](LICENSE)
