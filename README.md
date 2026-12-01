# desktop-pets

Animated pixel pets that live along the bottom of your desktop. They wander,
nap, get hungry, eat snacks, and chase a ball you can drag around with your
cursor.

Cross-platform (Windows, macOS, Linux), data-driven pet packs, no accounts and
no network access. The app ships as a ~1 MB archive built on the
[Neutralino](https://neutralino.js.org) runtime.

![MIT license](https://img.shields.io/badge/license-MIT-blue)

## Quick start

Download the archive for your platform from the
[releases page](https://github.com/Deepak-prajapati7/PETS/releases), unpack it,
and start it:

```bash
tar -xzf desktop-pets-mac-arm64.tar.gz
cd desktop-pets
./desktop-pets            # macOS / Linux
```

```bat
:: Windows
tar -xzf desktop-pets-win-x64.tar.gz
cd desktop-pets
desktop-pets.cmd
```

No Node.js, no Chromium download and nothing to install. The pet appears along
the bottom of the screen; right-click it for the action menu, or use the tray
icon to add another pet, hide the pets or quit.

Release archives:

| Platform | Archive | Runtime |
| --- | --- | --- |
| macOS 11+ (Apple silicon) | `desktop-pets-mac-arm64.tar.gz` | `neutralino-mac_arm64` |
| macOS 11+ (Intel) | `desktop-pets-mac-x64.tar.gz` | `neutralino-mac_x64` |
| macOS (universal) | `desktop-pets-mac-universal.tar.gz` | `neutralino-mac_universal` |
| Windows 10/11 (x64) | `desktop-pets-win-x64.tar.gz` | `neutralino-win_x64.exe` |
| Linux (x64) | `desktop-pets-linux-x64.tar.gz` | `neutralino-linux_x64` |
| Linux (arm64) | `desktop-pets-linux-arm64.tar.gz` | `neutralino-linux_arm64` |
| Linux (armhf) | `desktop-pets-linux-armhf.tar.gz` | `neutralino-linux_armhf` |

## What it does

- **One window per pet** - frameless, transparent, always on top and hidden
  from the taskbar. Only the pet itself is clickable; the rest of the window
  passes clicks through to the desktop.
- **Animated sprite sheets** - eight states: `idle`, `walk-left`, `walk-right`,
  `sleep`, `eat`, `play`, `hungry`, `happy`.
- **A behavior state machine** - every few seconds the pet picks a new action,
  walks along the bottom of the screen, flips at the edges, naps and reacts to
  being picked up and dropped.
- **Hunger and happiness** - stats decay over time, are saved between launches
  and apply gentle offline decay when you come back.
- **Pet-specific food** - each pack names its snack: elephants eat grass, the
  golden retriever and the lion eat meat, the cat eats fish.
- **Break reminders** - after 50 minutes of continuous screen time every pet
  suggests a break, and repeats the nudge until you actually step away.
- **Interactions** - right-click a pet for Feed, Sleep/Wake, Running, Playing,
  Jumping, Stats, Remove pet and Quit; click for hearts; drag the pet anywhere
  on screen and it falls back to the bottom; drag the play ball while the pet
  chases it.
- **Live stats card** - Stats opens a small card above the pet with animated
  hunger and happiness bars, its current activity and a mood line.
- **Tray app** - Show/Hide pets, Add `<pet>` for each installed pack, Remove
  `<pet>` for each running pet, and Quit.
- **Multiple pets** - each pet gets its own window, process and saved stats.
- **Pet packs** - add a folder with a `pet.json` and PNG sprite sheets. No code
  changes required; the cat, dog, elephant and lion are included.
- **Private by design** - no accounts, telemetry, analytics or remote code. The
  app makes no network requests at runtime.

## Requirements

Release archive: a desktop session only. macOS 11 or newer, Windows 10/11, or a
Linux desktop with X11 and a compositor (see [platform notes](#platform-notes)).

From source and for the CLI: **Node.js 18 or newer** (developed on 20 and 22).
`npm test` needs nothing else.

## Development

The production runtime is Neutralino. `bin/` holds the platform runtime
binaries, which are downloaded rather than committed:

```bash
git clone https://github.com/Deepak-prajapati7/PETS.git
cd PETS
npm ci
npm run runtime        # downloads the Neutralino binaries into bin/ (once, needs network)
npm test
npm run dev
```

`npm run dev` launches the app from the checkout; press **Ctrl+C** to stop the
controller and every pet window. From a second terminal, `npm run stop` does the
same and works on macOS, Linux and Windows.

`npm run runtime` uses the official `@neutralinojs/neu` CLI, so the binaries
match the version pinned in `neutralino.config.json`. Without them `npm run dev`
cannot start; the CLI says so instead of failing silently.

The other development checks:

```bash
npm test               # engine, loader, store and CLI tests (node:test)
npm run lint           # syntax, line endings, disallowed patterns
npm run format:check   # whitespace/line-ending house style
npm run smoke          # legacy Electron renderer check (needs devDependencies)
npm run pack           # release archives in dist/
```

`npm run smoke` is the only thing that uses Electron, and Electron is a
**devDependency**: it drives the old Electron shell, which was replaced by the
Neutralino one for shipping. It launches real windows, exercises feed/play and
captures screenshots, and is useful when you touch the shared renderer in
`src/renderer/`. The shipped app never loads Electron.

### Project structure

```text
desktop-pets/
├── bin/cli.js                 command line interface
├── neutralino.config.json     Neutralino app config (window, data folder, CSP)
├── resources/                 Neutralino shell
│   ├── controller.html/.js    app lifecycle, tray, pet processes, state
│   ├── pet.html               one window per pet (shared renderer)
│   ├── stats.html             live stats card window
│   ├── pet-menu.css           right-click menu styling
│   └── js/                    Neutralino client, module loader, window bridges
├── src/
│   ├── pet-engine.js          stats + behavior (no Electron, no DOM)
│   ├── pet-loader.js          pet pack validation and discovery
│   ├── store.js               atomic JSON persistence and offline decay
│   ├── renderer/              shared canvas renderer + styles
│   ├── main.js                legacy Electron shell (dev smoke test only)
│   ├── preload.js             legacy Electron preload
│   └── stats-preload.js       legacy Electron stats preload
├── pets/<id>/                 pet.json + eight PNG sheets per pack
├── scripts/                   dev runner, packager, lint, format, sprites, smoke
├── test/                      node:test suites
├── assets/tray-icon.png
├── docs/ARCHITECTURE.md
├── SECURITY.md, CODE_OF_CONDUCT.md, CONTRIBUTING.md, ARTWORK-LICENSE.md
└── README.md
```

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for how the pieces fit
together, how IPC works and how a pet travels from `pet.json` to pixels.

## CLI

The CLI is plain Node and works from a checkout, from an extracted release
archive, or from a global install:

```bash
node bin/cli.js run cat            # from a checkout or release folder
desktop-pets run cat               # after a global install
```

| Command | What it does |
| --- | --- |
| `desktop-pets run <pet...>` | Launch one or more pets in the background |
| `desktop-pets list` | List installed pet packs |
| `desktop-pets stats` | Show saved hunger and happiness |
| `desktop-pets reset <pet>` | Reset a pet to full hunger and happiness |
| `desktop-pets --help` | Show help |
| `desktop-pets --version` | Print the version |

`desktop-pets help`, `-h` and `-v` are aliases. Mix pets freely:
`desktop-pets run cat dog`. Running `run` while the app is already open does
nothing and tells you to use the tray: the app is single-instance, so a second
controller (and a second tray icon) never starts.

The four bundled packs are `cat`, `dog` (a golden retriever), `elephant` and
`lion`.

### Global install

```bash
npm install -g github:Deepak-prajapati7/PETS
```

A global install provides the `desktop-pets` command. The Neutralino runtime is
not part of an npm package (npm cannot ship seven platform binaries), so `run`
needs either an extracted release archive or a checkout where `npm run runtime`
has fetched the binaries. `list`, `stats` and `reset` work everywhere. The
package is not published on npm yet, so `npx desktop-pets` cannot work.

## Using your pets

| Interaction | Result |
| --- | --- |
| **Click the pet** | A burst of hearts and a happy reaction |
| **Drag the pet** | Pick it up anywhere on screen; release and it falls back to the bottom |
| **Right-click the pet** | Open the action menu for that pet |
| **Feed** | Drops that pet's food into its window (cat: fish, dog/lion: meat, elephant: grass); it walks over and eats it, hunger +35 |
| **Sleep / Wake** | Sleep naps and slows stat decay; Wake brings the pet back; clicking a sleeping pet also wakes it |
| **Running** | The pet sprints across the screen for a burst, then settles back to idle |
| **Playing** | A ball bounces around, the pet chases it, happiness increases; drag the ball yourself to tease it |
| **Jumping** | The pet hops in place with a happy bounce |
| **Stats** | Open a live card with hunger and happiness bars; it follows the pet and updates as you watch |
| **Remove pet** | Remove that pet from the desktop; its stats stay saved, and the tray brings it back |
| **Tray: Show/Hide pets** | Hide every pet without quitting |
| **Tray: Add `<pet>`** | Open another installed pet |
| **Tray: Quit** | Save stats and exit |

### Break reminders

After 50 minutes without a pause every pet shows a bubble with a gentle break
suggestion, and repeats it every 30 minutes while you keep going. Five idle
minutes count as a break and restart the clock. The reminder never changes
stats, wakes a sleeping pet or interrupts eating and play. The timings live in
the `BREAK` object at the top of `resources/controller.js`.

### Stats

Hunger and happiness are `0-100`:

- Awake hunger decays about 1 point every 40 seconds, happiness about 1 point
  every 70 seconds. Sleeping slows both by 80%.
- Hunger below 30 makes the pet look hungry, occasionally play its hungry
  animation and show a speech bubble.
- Feeding adds 35 hunger (and 4 happiness), playing adds 7 happiness, petting
  adds 1.5, jumping a small boost.
- Stats are saved every 15 seconds and on quit. After the app was closed the pet
  loses at most 55 hunger and 45 happiness, based on elapsed time and capped at
  7 days. Stats never go below zero - pets cannot die.

## Data and configuration

State lives in one JSON file per platform:

| Platform | Location |
| --- | --- |
| macOS | `~/Library/Application Support/io.github.desktoppets.app/state.json` |
| Windows | `%APPDATA%\io.github.desktoppets.app\state.json` |
| Linux | `${XDG_CONFIG_HOME:-~/.config}/io.github.desktoppets.app/state.json` |

The folder name is the `applicationId` in `neutralino.config.json`; the
Neutralino runtime chooses the location and the CLI resolves the same path, so
`desktop-pets stats` always agrees with the running app. Stats saved by the old
Electron build (`.../desktop-pets/state.json`) are copied across the first time
the new app or CLI looks for state.

Everything else in that folder is runtime coordination (`ipc.json`, `init.json`,
`running.json`, per-pet inbox files) and can be deleted while the app is closed.

| Variable | Effect |
| --- | --- |
| `DESKTOP_PETS_DATA_DIR` | Use a different data folder for both the app and the CLI |
| `DESKTOP_PETS_DEBUG=1` | Write `debug.log` in the data folder and log IPC traffic |
| `DESKTOP_PETS_PETS_DIR` | Look for pet packs in another folder (CLI and loader only) |

```bash
DESKTOP_PETS_DATA_DIR=/tmp/my-pets node bin/cli.js run cat
```

Set `DESKTOP_PETS_DATA_DIR` as an environment variable in your shell profile to
make it stick; the app reads it when it starts.

## Adding a pet

A pet pack is a folder in `pets/`:

```text
pets/
└── otter/
    ├── pet.json
    ├── idle.png
    ├── walk-left.png
    ├── walk-right.png
    ├── sleep.png
    ├── eat.png
    ├── play.png
    ├── hungry.png
    └── happy.png
```

The folder name is the id you pass to the CLI. Nothing else needs to change:
the app validates the pack on load, lists it in the tray and can start it.

### `pet.json`

```json
{
  "name": "Otter",
  "description": "A splashy little otter who never stops playing.",
  "author": "Your Name",
  "version": "1.0.0",
  "frameWidth": 48,
  "frameHeight": 48,
  "scale": 3,
  "bottomPadding": 8,
  "food": "fish",
  "animations": {
    "idle": { "file": "idle.png", "frames": 6, "fps": 3 },
    "walk-left": { "file": "walk-left.png", "frames": 6, "fps": 8 },
    "walk-right": { "file": "walk-right.png", "frames": 6, "fps": 8 },
    "sleep": { "file": "sleep.png", "frames": 2, "fps": 1.5 },
    "eat": { "file": "eat.png", "frames": 4, "fps": 6 },
    "play": { "file": "play.png", "frames": 4, "fps": 7 },
    "hungry": { "file": "hungry.png", "frames": 2, "fps": 2 },
    "happy": { "file": "happy.png", "frames": 4, "fps": 7 }
  }
}
```

| Field | Meaning |
| --- | --- |
| `name` | Display name in the tray and menus |
| `description`, `author`, `version` | Optional pack metadata |
| `frameWidth`, `frameHeight` | Size of one frame in the sprite sheet, in pixels (8-1024) |
| `scale` | Display scale, 1-12; `3` turns a 48x48 frame into a 144x144 sprite |
| `bottomPadding` | Gap between the pet and the bottom of its window (default `8`, 0-64) |
| `food` | Snack dropped on Feed: `meat`, `fish`, `grass` or `seeds` (default `meat`) |
| `animations` | One entry per required state |

Each animation needs a `file` (a plain `.png` name in the same folder, no paths),
`frames` (1-120, horizontal strip) and `fps` (`0-60`). The image width **must**
equal `frameWidth * frames` and its height must equal `frameHeight`.

A pack is data only: it cannot contain JavaScript, and the loader rejects it if
it tries. Packs are also limited to 8 MB per sheet, 32 MB in total and 16
megapixels per sheet, and metadata strings are capped at 200 characters
(1000 for descriptions) - all far above what a hand-drawn pixel pet needs.

The starter art is generated by `npm run sprites`. You can replace any PNG (or
the whole pack) with real art; the engine only reads `pet.json`.
[CONTRIBUTING.md](CONTRIBUTING.md) has the full pack guide and PR checklist, and
[ARTWORK-LICENSE.md](ARTWORK-LICENSE.md) explains what art may be submitted.

## Platform notes

### Support levels

| Platform | Status | Notes |
| --- | --- | --- |
| macOS 11+ (arm64, x64) | **Supported** | Developed and verified here: windows, tray, drag, click-through, quit |
| Windows 10/11 (x64) | **Supported, not verified by the maintainer** | The same code paths exist; no Windows machine was available to run the current release |
| Linux x64/arm64/armhf, X11 + compositor | **Supported, not verified by the maintainer** | Needs a compositing WM for transparency |
| Linux Wayland | **Experimental** | Transparency, click-through and idle detection depend on the compositor |
| Linux without a compositor, containers, headless | **Unsupported** | Windows render opaque and the tray may be missing |

### macOS

- The Dock icon is hidden and the app is driven from the menu bar.
- Release archives are **not signed or notarized yet**. macOS quarantines
  downloaded binaries: either right-click the app and choose **Open**, or run
  `xattr -d com.apple.quarantine ./desktop-pets` once. See
  [packaging](#packaging-and-signing) for the planned signing work.
- Quit from the tray or a pet's right-click menu. The tray is built once per
  run; removal and addition are reflected in the pet windows instead (a
  Neutralino limitation on macOS).

### Windows

- Works on Windows 10 and 11. The pet window is excluded from the taskbar.
- The tray icon lives in the notification area.
- Release archives are unsigned, so SmartScreen shows "Windows protected your
  PC" the first time. Choose **More info -> Run anyway**. Code signing is
  planned; see [packaging](#packaging-and-signing).

### Linux

- **Transparency requires a compositing window manager.** GNOME, KDE Plasma and
  most modern desktops composite by default; minimal X11 setups without a
  compositor show an opaque window behind the pet (install `picom`).
- **Wayland**: transparency, click-through and idle detection depend on the
  compositor and are experimental. If pets render as an opaque rectangle, log
  into an X11/XWayland session.
- **Tray icons** on GNOME need an AppIndicator extension such as
  `gnome-shell-extension-appindicator`. Without a tray, use a pet's right-click
  **Quit**.
- **Break reminders** read system idle time; some Wayland compositors report
  none, which turns reminders off for that session.
- Running as root or inside a container is unsupported.

### Multi-monitor

Pets use the **primary display's work area**, measured once when the app
starts. The engine clamps every position to those bounds, so a pet can never be
stranded off-screen (negative coordinates from a display arranged left of the
main one included). Dragging a pet onto a second monitor is not supported yet.
Because the area is captured at launch, restart the app after changing display
arrangement, resolution or scaling.

## Troubleshooting

**The command returned immediately and no pet appeared.**
That is expected: the app is detached. Wait a moment, then check the tray (or
the menu bar) and choose **Show pets**.

**`desktop-pets run cat` says the runtime is missing.**
The npm package does not include platform binaries. Use an extracted release
archive, or in a checkout run `npm run runtime` once.

**No pets are listed.**
Run `desktop-pets list`. In a checkout the `pets/` folder may be empty; run
`npm run sprites` to regenerate the starter art.

**The stats reset did not apply.**
`desktop-pets reset cat` writes the state file, but a running app keeps its
in-memory stats and saves them again. Quit and relaunch the pet after resetting.

**A pet pack does not appear.**
The loader validates `pet.json`, the required animations, PNG headers, frame
counts and the size limits. Run `npm test` after adding a pack, or
`DESKTOP_PETS_DEBUG=1 npm run dev` and read `debug.log` in the data folder.
Restart the app after installing a new pack.

**Pet windows are invisible or duplicated after an update.**
Quit all pets with `npm run stop` (or the tray), then start again. Stale runtime
processes from an old version can keep the tray icon.

**I want to start over.**

```bash
desktop-pets reset cat
rm -rf "$HOME/Library/Application Support/io.github.desktoppets.app"   # macOS
```

## Performance

Pets are meant to sit on a desktop for hours, so idling is cheap:

- The behavior simulation ticks at 25 Hz inside the controller; a pet window is
  only moved when its rounded position changes.
- The controller writes one shared `ipc.json` and pet windows poll it at ~23 Hz,
  instead of a message per window per frame. Hiding the controller throttles
  timers to ~1 Hz, which is why it stays a shown 1x1 transparent window.
- The renderer draws on the next sprite frame (3-8 per second) rather than
  requesting 60 animation frames per second.
- A sitting pet sends no state changes at all.

These are design properties, not benchmarks: no CPU or memory profile has been
recorded yet for 1, 5, 10 or 20 pets, so treat high pet counts as untested on
low-end hardware.

## Packaging and signing

```bash
npm run runtime                 # fetch the runtime binaries (once)
npm run pack                    # current platform -> dist/desktop-pets-<platform>.tar.gz
npm run pack -- --all           # all seven platforms
```

Each archive contains the runtime binary for that platform, the launcher
(`desktop-pets` and `desktop-pets.cmd`), `neutralino.config.json`, `package.json`,
`bin/cli.js`, `resources/`, `src/`, `pets/` and `assets/`. A single archive is
about 1 MB compressed (2.8 MB runtime). `npm run pack` writes into `dist/`, which
is git-ignored.

Signing is **not** implemented:

- **macOS**: a release should be built with a Developer ID Application
  certificate, hardened runtime and `com.apple.security.cs.allow-jit` if the
  webview needs it, then notarized with `notarytool` and stapled. The archive
  should be attached to a GitHub release. Until then users see the quarantine
  prompt described above.
- **Windows**: sign `neutralino-win_x64.exe` (or the packaged archive) with an
  EV/OV certificate and timestamp it; this also clears most SmartScreen
  warnings.

Nothing in this repository claims signed builds.

## Release process

1. Update `version` in `package.json` and `neutralino.config.json`.
2. Run `npm test && npm run lint && npm run format:check`.
3. Run `npm run pack -- --all` and sanity-check one archive by extracting and
   launching it.
4. Tag the release and attach the archives to a GitHub release with highlights.
5. Keep `CHANGELOG`-style notes in the release body; there is no npm publish
   step yet.

## Privacy

No accounts, no telemetry, no analytics, no crash reporting, no remote code and
no network requests at runtime: the app only reads its own files on disk.
Everything the app saves stays in the data folder listed above. `npm run
runtime`, `npm run pack` and `npm ci` use the network because they download
build tools; the app itself does not.

## Contributing

Pet packs, bug reports and code contributions are welcome. Read
[CONTRIBUTING.md](CONTRIBUTING.md) for the pack guide and PR checklist, and
[CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) for the expected behavior. Security
reports go through [SECURITY.md](SECURITY.md).

## License

Code is [MIT](LICENSE) © 2026 desktop-pets contributors. The bundled sprite art
is original placeholder artwork created by `scripts/generate-placeholder-sprites.js`
and is released under the same MIT license - see
[ARTWORK-LICENSE.md](ARTWORK-LICENSE.md). No third-party characters, brands or
game assets are included.
