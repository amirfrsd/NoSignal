# NoSignal: plan

A self-hosted push notification panel. You run it on your own server, add your apps, and send notifications from a web panel or an API. iOS first, with Android designed in but not built yet.

## The pieces

| Piece | What it is |
|---|---|
| Server | Stores apps, devices and users, and sends notifications through Apple |
| Web panel | Where you manage apps, see users, send notifications and read the setup guide |
| iOS SDK | A Swift framework you add to your iOS app |
| Example app | A small iOS app that uses the SDK, for testing and as a reference |

## Tech choices

- **Server:** Node 26 with TypeScript, which Node runs directly, so there is no build step.
- **Database:** SQLite, one file on disk. No database server to run, and backups are simple.
- **Panel:** Preact, served by the same server.
- **Hosting:** one Docker container, started with `docker compose up`.
- **iOS SDK:** Swift, no third-party dependencies, targeting iOS 15 and later if Xcode 27 allows it.

`node:sqlite` is still labelled "release candidate" by Node, so all database access goes through one file and can be swapped if needed.

## Features

### Apps

- Any number of apps, each with its own settings, keys, users and history.
- iOS settings: bundle ID plus one of:
  - **`.p8` key** (recommended): file, Key ID and Team ID. Newer Apple keys can be limited to Sandbox or Production, so a separate key can be stored for each.
  - **`.p12` certificate:** file and password. The panel reads the bundle ID, environment and expiry date from it, and warns before it expires.
- Keys and certificates are checked on upload and encrypted on disk.

### Two keys per app

| Key | Where it goes | What it can do |
|---|---|---|
| Public app key | Inside the iOS app | Register devices and report opens |
| Secret server key | Your backend only | Send notifications and read users |

They are separate because anything inside an iOS app can be extracted. With a single key, anyone who pulled it out could send notifications to all your users. Both keys can be replaced from the panel.

Because the public key can be extracted, someone could also register a device under another person's user ID. An optional "identity verification" setting prevents this by requiring a signature from your backend.

### Users and devices

- Users (by the ID your app gives them) and their devices, plus anonymous devices.
- Per device: model, iOS version, app version, language, time zone, tags, permission status, last seen, Sandbox or Production.
- Search, filter, send a test to one device, delete a user or device.

### Sending

- Audience: everyone, specific users, specific devices, or by tag.
- Title, subtitle, text, image, sound, badge, grouping, category, interruption level, priority, expiry.
- Silent (background) notifications.
- Custom data fields, or a fully custom JSON payload, checked against Apple's 4 KB limit.
- Send now or schedule.
- History with sent, failed and opened counts. Failures are explained in plain language.
- Automatic retry for temporary errors. Dead device tokens are switched off automatically.

"Sent" means Apple accepted the notification. Apple does not report back whether a phone received it, so the SDK's notification extension does. The Stats page charts sent, delivered and opened per day, new devices, and app and iOS versions.

### iOS SDK

- Setup in a few lines; also works with SwiftUI apps.
- Ask permission, identify and log out a user, set tags, opt out, react to an opened notification.
- Detects Sandbox or Production by itself. Retries when offline.
- A second small module for showing images and reporting deliveries, used in a notification service extension.
- Swift Package Manager: add the GitHub URL in Xcode.
- CocoaPods: installed from the GitHub URL. The public CocoaPods registry became read-only in December 2026, so it cannot be listed there.

### Help page

Inside the panel, step by step: creating the `.p8` key, creating a `.p12`, Xcode setup, installing the SDK, images, sending from your backend, putting the panel online with HTTPS, and troubleshooting. Code samples are filled in with the selected app's real address and public key.

### Security

- The owner account needs a one-time code from the server log, so a stranger cannot claim a new panel.
- Hashed passwords, login rate limiting, protected sessions.
- One owner account. The owner can invite people with a one-time link and give them view, send or manage access to each app.

## Build order

Each step is tested, committed and pushed before the next.

1. **Server base:** database, admin login, apps, keys, encrypted credentials.
2. **Sending:** Apple connection for `.p8` and `.p12`, queue, retries, scheduling. Tested against a fake Apple server.
3. **Public API:** device registration, opens, sending from a backend.
4. **Web panel:** apps, users, compose, history, settings.
5. **iOS SDK and example app:** built with Xcode and run in the simulator against the server.
6. **Help page, Docker, README**, and a tagged first version so Xcode can install it.

## Needed from you at the end

A real notification needs an Apple Developer account and a `.p8` or `.p12`. You upload it in the panel yourself. Never commit it: this repository is public.

## Not in the first version

- Android sending (Firebase). The database, API and panel are laid out so it can be added without redoing them.
- Live Activities, VoIP and widget notifications.
- Live charts of a notification while it is being sent.
