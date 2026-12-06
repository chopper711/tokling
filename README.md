# Tokling

English | [简体中文](README.zh-CN.md)

**A desk pet for your AI coding subscriptions.** Put a spare phone on your desk in landscape: a pair of glowing eyes on one side, your Claude Code / Codex / Antigravity quota on the other, plus how much your subscriptions saved you at API prices. When the AI on your computer finishes or needs approval, your phone and Apple Watch tap you — and you can approve, or start a chat with Claude Code, Codex or Antigravity, right from the phone.

- Website & downloads: https://chopper711.github.io/tokling/
- Installers are also on [GitHub Releases](https://github.com/chopper711/tokling/releases)
- License: MIT. Tokling is an independent tool, not affiliated with Anthropic, OpenAI, Google, DeepSeek or Moonshot.

## Repository layout

| Path | What's inside |
|---|---|
| `helper/` | Tokling Helper for Mac and Windows (Bun + TypeScript): reads local AI tool usage and DeepSeek / Kimi balances, advertises itself on the local network, talks to the phone end-to-end encrypted, and drives Claude Code / Codex / Antigravity for chats started on the phone |
| `ios/` | iPhone app, Apple Watch app and widgets (SwiftUI) |
| `android/` | Android port (Kotlin + Jetpack Compose) |
| `desktop/` | Mac menu-bar app and packaging scripts |
| `website/` | Project website |
| `docs/` | Design docs (in Chinese), starting at `docs/design.md` |

Contributor notes and common commands live in `CLAUDE.md` (in Chinese).

## Computer

Most people just need the installer:

| OS | Installer | How to use |
|---|---|---|
| Mac | `Tokling-Helper-<version>.dmg` | Drag it into Applications and open it. A pair of eyes appears in the menu bar; click it for the control panel. "Launch at login" is at the bottom. |
| Windows | `Tokling-Windows-<version>.zip` | Unzip and double-click `Tokling.exe`. An eye icon appears in the system tray, and the control panel opens the first time. |

The control panel is served by the helper at `http://127.0.0.1:47615/ui` and only opens on the same computer. It shows paired phones, the pairing code, each provider's quota, running AI sessions, the refresh interval and launch-at-login.

The Windows build is not code-signed, so SmartScreen will warn you the first time. Click "More info → Run anyway".

### Run from source

```bash
cd helper
bun install
bun run src/cli.ts serve        # start; tap this computer on the phone, then click Allow here
bun run src/cli.ts snapshot     # print one full snapshot to check every provider can be read
bun test                        # tests
```

Build a single executable and run it at login:

```bash
bun run build:mac               # → dist/tokenpet (Windows: bun run build:win)
./dist/tokenpet install         # run at login; logs go to ~/.tokenpet/helper.log
./dist/tokenpet pair            # fallback: print a 6-digit pairing code
./dist/tokenpet ui              # open the local control panel
```

Other commands:

```bash
./dist/tokenpet key deepseek sk-xxx     # DeepSeek balance
./dist/tokenpet key kimi sk-xxx         # Kimi Open Platform balance
./dist/tokenpet key kimi-code xxx       # Kimi Code membership quota
./dist/tokenpet price antigravity 20    # set a monthly plan price (USD) for the savings math
./dist/tokenpet devices                 # paired phones; `devices clear` removes them all
./dist/tokenpet doctor                  # check each provider's data one by one
```

Build the desktop installers (output in `desktop/dist/`):

```bash
desktop/build.sh            # Mac dmg + Windows zip
desktop/build.sh mac        # Mac only
desktop/build.sh win        # Windows only
```

Notes:
- The first time the helper reads your Claude quota, macOS asks for access to "Claude Code-credentials" in the Keychain. Choose "Always Allow".
- Antigravity is read through its own CLI, `agy -p /usage --output-format json` (no model call, no tokens used). Install the CLI from Antigravity first.
- DeepSeek and Kimi use their official balance APIs; spending is tracked from the balance going down.
- The helper has no third-party runtime dependencies. The approach for reading Codex and Claude usage was informed by CodexBar (MIT); the code is an independent implementation.
- Config and cache live in `~/.tokenpet/`.

## Phone

### iPhone and Apple Watch

```bash
cd ios && xcodegen          # regenerate the project after editing project.yml
```

1. Open `ios/TokenPet.xcodeproj` and set your own Team under the TokenPet target's Signing & Capabilities.
2. Connect your iPhone by cable and turn on Developer Mode in Settings → Privacy & Security.
3. Pick your iPhone at the top of Xcode and hit Run. The first time, trust the developer in Settings → General → VPN & Device Management.
4. The app starts with demo data. Go to Settings → Connect a computer → tap your computer, then click Allow on the computer.

The Watch app installs together with the iPhone app. Apps signed with a free Apple ID need reinstalling every 7 days.

### Android

A signed APK is available on the website. To build from source you need JDK 17 or 21:

```bash
cd android
./gradlew :app:assembleDebug     # → app/build/outputs/apk/debug/
```

## Features

- **Quota panel**: a ring per provider, reset countdowns and 30-day usage. The white tick on each ring marks where an even pace would be; if you're on track to run out before the reset, it tells you what time.
- **Savings**: tokens used, priced at public API rates, compared with what you pay for subscriptions. An estimate, not a bill.
- **Session alerts**: the helper tracks every AI session on your computer. Done, stuck or waiting for approval — your phone, watch and Dynamic Island light up together.
- **Remote control**: approve or deny tool calls from the phone, start new chats or continue existing ones. End-to-end encrypted, local network only.
- **The pet**: 27 expressions, 4 looks, 5 themes, and a haptic for every kind of touch. Leave it alone and it finds things to do, then dozes off.
- **Apple Watch, widgets and Dynamic Island**: keep your quota in sight without opening the app.
- **Share cards**: show off your savings, 30 days of tokens eaten, or your pet's level and achievements.
- **Levels and collection**: tokens eaten set the level; achievements unlock new themes and accessories.
- **Burn-in protection**: the whole screen shifts a few pixels every 3 minutes and dims from 11 pm to 7 am.

### Interactions

| Gesture | Pet | Haptic |
|---|---|---|
| Tap | Blinks and bounces | Light pop |
| Double-tap | Happy squint, sparks | Two rising taps |
| Tap 5 times | Gets angry, tilts its head | Two heavy thuds |
| Press and hold | Purrs, hearts on release | Continuous purr |
| Drag | Eyes follow your finger | Fine ticks |
| Stroke back and forth | Heart eyes | Heartbeat |
| Shake the phone | Spiral eyes, dizzy | A rattle |
| Tilt the phone | Looks downhill | — |
| Savings go up | Smug, coins fly | Rising chime |
| Quota above 85% | Sweating | Warning |
| Untouched for 10 minutes | Falls asleep; a touch startles it awake | Jolt |
| Computer disconnected | Dims, looks around, glitches now and then | — |

## Privacy

Data only travels over your local network between your own computer and phone. Nothing goes through our servers, and there's no account to sign up for.
