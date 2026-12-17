# Desktop Pets

Animated pixel pets that live along the bottom of your desktop. They wander,
nap, get hungry, eat snacks, and chase a ball you can drag around with your
cursor.

Desktop Pets is a **standalone desktop application** (built on
[Neutralino](https://neutralino.js.org)) with no accounts, no browser or
webpage requirement, and no network access at runtime.

![MIT license](https://img.shields.io/badge/license-MIT-blue)

## Features

- **One window per pet** - frameless, transparent, always on top and hidden
  from the taskbar/Dock. Only the pet itself is clickable; transparent space
  lets clicks pass through.
- **Animated sprite sheets** - eight states: `idle`, `walk-left`, `walk-right`,
  `sleep`, `eat`, `play`, `hungry`, `happy`.
- **Behavior state machine** - pets walk along the bottom of the screen, turn
  around at edges and around other pets, nap, and react to being picked up and
  dropped.
- **Hunger and happiness** - stats decay gently over time, persist between
  launches, and apply capped offline decay when you reopen the app.
- **Pet-specific snacks** - each pack declares its food (cat: fish, dog & lion:
  meat, elephant: grass).
- **Break reminders** - after 50 minutes of active use, pets display a gentle
  break suggestion without changing stats or interrupting sleep, eating, or play.
- **Right-click & tray controls** - right-click a pet for Feed, Sleep/Wake,
  Running, Playing, Jumping, Stats, Remove pet, and Quit; use the tray/menu-bar
  icon to Show/Hide pets, Add or Remove pets, and Quit Desktop Pets.
- **Live stats card** - opens a floating card above the pet with live hunger
  and happiness bars.
- **Single-instance protection** - launching Desktop Pets while it is already
  open avoids duplicate pets or tray icons and brings hidden pets back into view.
- **Data-driven pet packs** - four starter pets (`cat`, `dog`, `elephant`,
  `lion`) are bundled; new packs only need `pet.json` and PNG sprite sheets.
- **Private by design** - zero accounts, telemetry, analytics, or network calls.

---

## For Users

No Node.js, Python, terminal, or web browser is required to install or use
Desktop Pets.

### Install via npm (no git clone needed)

With Node.js 18+, install globally and launch directly (no repository clone needed):

```bash
# After publishing `desktop-pets` to npm:
npm install -g desktop-pets
desktop-pets run cat

# Or run directly without installing globally:
npx desktop-pets run cat
```

*(Until `npm publish` is run on npmjs.org, install directly from GitHub: `npm install -g github:Deepak-prajapati7/PETS` or `npx github:Deepak-prajapati7/PETS run cat`.)*

During installation, `postinstall` downloads and SHA-256-verifies only the
Neutralino runtime binary for your OS and CPU architecture (zero external npm
dependencies). If your network was offline during install or scripts were
skipped, `desktop-pets setup` (or `desktop-pets run cat`) fetches it
automatically.

### Download (no Node.js required)

Download the release for your operating system from the
[GitHub Releases page](https://github.com/Deepak-prajapati7/PETS/releases):

| Platform | Download | Architectures |
| --- | --- | --- |
| **macOS 11+** | `Desktop-Pets-<version>-macOS-universal.dmg` | Apple Silicon & Intel (Universal) |
| **Windows 10 / 11** | `Desktop-Pets-<version>-win-x64-setup.exe` (installer) or `Desktop-Pets-<version>-win-x64.zip` (portable) | x64 |
| **Linux (X11 + compositor)** | `Desktop-Pets-<version>-linux-x64.tar.gz`, `...-arm64.tar.gz`, or `...-armhf.tar.gz` | x64, arm64, armhf |

### Installation

#### macOS

1. Open `Desktop-Pets-<version>-macOS-universal.dmg`.
2. Drag **Desktop Pets.app** into your **Applications** folder.
3. Eject the disk image.

> **First launch note (unsigned app):** Release builds are not notarized with
> an Apple Developer ID yet. On first launch, right-click **Desktop Pets.app**
> in **Applications** and choose **Open** (or go to **System Settings ->
> Privacy & Security -> Open Anyway**).

#### Windows

**Option A - Installer (recommended):**

1. Double-click `Desktop-Pets-<version>-win-x64-setup.exe`.
2. Follow the setup wizard. It installs Desktop Pets and creates Start Menu and
   Desktop shortcuts.

**Option B - Portable zip:**

1. Right-click `Desktop-Pets-<version>-win-x64.zip` and choose **Extract All...**.
2. Open the extracted folder and double-click **Desktop Pets.exe**.

> **First launch note (unsigned app):** Windows SmartScreen may show "Windows
> protected your PC" on unsigned builds. Click **More info -> Run anyway**.

#### Linux

1. Extract the archive (from your file manager or `tar -xzf Desktop-Pets-<version>-linux-x64.tar.gz`).
2. Double-click **desktop-pets** (or launch `./desktop-pets`).

### Running & using Desktop Pets

Launch **Desktop Pets** from **Applications** (macOS), the **Start Menu** or
**Desktop** shortcut (Windows), or your extracted folder (Linux).

| Interaction | Result |
| --- | --- |
| **Click the pet** | Burst of hearts and a happy reaction (wakes a sleeping pet) |
| **Drag the pet** | Pick it up anywhere on screen; release to drop it back down |
| **Right-click the pet** | Open that pet's menu (Feed, Sleep/Wake, Running, Playing, Jumping, Stats, Remove pet, Quit) |
| **Playing** | Drag the bouncing ball while the pet chases it |
| **Menu-bar / System tray icon** | Show/Hide pets, Add `<pet>`, Remove `<pet>`, or **Quit Desktop Pets** |

### Terminal commands

With Node.js installed, use the CLI to add and remove pets while Desktop Pets
is already running:

```bash
desktop-pets list
desktop-pets run cat dog       # launch the app or add both pets to it
desktop-pets remove cat        # remove one pet; its saved stats stay
desktop-pets remove --all      # remove every pet and leave the tray app open
desktop-pets stats
desktop-pets stop               # close every pet and quit the app
```

The same commands work with `npx desktop-pets` or `node bin/cli.js` from a
source checkout. Right-click a pet and choose **Stats** for its live stats
card, or **Feed**, **Playing**, **Running**, and **Jumping** to interact with it.

### Quitting Desktop Pets

- **From the system tray / menu bar (recommended):** Right-click (or click on
  macOS) the **Desktop Pets** tray/menu-bar icon and choose **Quit Desktop Pets**.
- **From a pet:** Right-click any pet and choose **Quit**.

**Hide pets** only hides the pet windows while keeping the app open in the
menu bar/tray. **Quit Desktop Pets** saves all stats, closes every pet and
stats window, stops all timers, and completely terminates the application.

### Updating

Desktop Pets does not run a background auto-updater or download executables
from the internet. To update:

1. Right-click the tray/menu-bar icon and choose **Quit Desktop Pets**.
2. Download the newer release and replace **Desktop Pets.app** (macOS) or run
   the new installer / extract the new archive (Windows/Linux).

Your saved stats are stored separately in your user data folder and are
preserved automatically across updates.

### Uninstall

#### Remove all pets & data with a single command

If you have Node.js / the CLI installed (or via `npx`):

```bash
# Stops all running pets, removes saved pet data/cache, and removes installed app bundles:
desktop-pets uninstall

# Or if installed globally via npm, remove everything + the npm package in one command:
desktop-pets uninstall && npm uninstall -g desktop-pets
```

You can also stop all running pets at any time without deleting saved stats:

```bash
desktop-pets stop
```

#### macOS (manual GUI / terminal)

**Remove application (GUI):**

1. Quit Desktop Pets from the menu-bar icon (**Quit Desktop Pets**).
2. Open **Finder -> Applications**.
3. Drag **Desktop Pets.app** to the **Trash** and empty the Trash.

**Remove application + all user data (complete cleanup):**

First remove **Desktop Pets.app** as shown above, then open **Terminal** and
delete the Desktop Pets data folder (`io.github.desktoppets.app`):

```bash
rm -rf "$HOME/Library/Application Support/io.github.desktoppets.app"
```

#### Windows

**Uninstall application (GUI):**

- **If installed via the setup `.exe`:**
  1. Right-click the tray icon and choose **Quit Desktop Pets**.
  2. Open **Settings -> Apps -> Installed apps** (or **Control Panel -> Programs and Features**).
  3. Find **Desktop Pets**, click the menu (`...`), and select **Uninstall**.
- **If using the portable `.zip`:**
  1. Quit Desktop Pets from the tray icon.
  2. Delete the extracted `Desktop-Pets-<version>-win-x64` folder.

**Uninstall application + remove all user data (complete cleanup):**

Uninstall the application first, then delete the Desktop Pets data folder
(`%APPDATA%\io.github.desktoppets.app`):

```bat
rmdir /s /q "%APPDATA%\io.github.desktoppets.app"
```

Or in PowerShell:

```powershell
Remove-Item -Recurse -Force "$env:APPDATA\io.github.desktoppets.app"
```

#### Linux

**Remove application:**

Quit Desktop Pets from the tray icon and delete the extracted
`Desktop-Pets-<version>-linux-*` folder.

**Remove application + all user data (complete cleanup):**

```bash
rm -rf "${XDG_CONFIG_HOME:-$HOME/.config}/io.github.desktoppets.app"
```

---

## Data and Configuration

Pet stats are stored in one `state.json` file per platform (matching
`applicationId` `io.github.desktoppets.app` in `neutralino.config.json`):

| Platform | Data folder |
| --- | --- |
| macOS | `~/Library/Application Support/io.github.desktoppets.app` |
| Windows | `%APPDATA%\io.github.desktoppets.app` |
| Linux | `${XDG_CONFIG_HOME:-~/.config}/io.github.desktoppets.app` |

Runtime coordination files (`ipc.json`, `init.json`, `running.json`,
`controller.lock`, `control.jsonl`, `inbox-<pet>.jsonl`) live in the same
folder and are cleaned up or safe to remove while the app is closed.

Environment overrides:

| Variable | Effect |
| --- | --- |
| `DESKTOP_PETS_DATA_DIR` | Use a custom data folder |
| `DESKTOP_PETS_DEBUG=1` | Write `debug.log` in the data folder |
| `DESKTOP_PETS_PETS_DIR` | Look for pet packs in a custom folder (CLI/loader) |

---

## Platform Notes

| Platform | Status | Notes |
| --- | --- | --- |
| macOS 11+ (Apple Silicon & Intel) | **Supported** | Universal `.app` and `.dmg`; menu bar controls, drag, click-through, clean quit verified |
| Windows 10 / 11 (x64) | **Supported (installer & portable tested via build; runtime unverified on a Windows host in this repo)** | Excludes windows from taskbar; uses notification area tray |
| Linux (X11 + compositor) | **Supported (unverified on a Linux host in this repo)** | Requires a compositing WM (`picom`, GNOME, KDE) for transparent windows |
| Linux Wayland | **Experimental** | Transparency and click-through depend on compositor support |

- **macOS tray note:** Neutralino's macOS tray implementation crashes if
  rebuilt multiple times, so the tray menu is populated once on launch; newly
  added/removed pets update their desktop windows directly.
- **Linux tray note:** GNOME users may need `gnome-shell-extension-appindicator`.
- **Multi-monitor:** Pets use the primary display's work area captured at launch
  and clamp coordinates within those bounds.

---

## For Developers

### Prerequisites

- **Node.js 18 or newer** (CI runs on Node 20 and 22)
- Optional for building Windows `.exe` installers on Linux/macOS/Windows: **NSIS (`makensis`)**

### Clone and run from source

```bash
git clone https://github.com/Deepak-prajapati7/PETS.git
cd PETS
npm ci --ignore-scripts
npm run runtime        # downloads Neutralino runtime binaries into bin/ (once)
npm test
npm run dev
```

Press **Ctrl+C** in the terminal (or run `npm run stop` from a second terminal)
to stop the controller and all pet windows.

### Testing and checks

```bash
npm test               # unit, loader, store, validation, and CLI tests (node:test)
npm run lint           # syntax, LF line endings, disallowed patterns
npm run format:check   # formatting check
npm run smoke          # Electron renderer smoke test (requires full `npm install`)
```

### Build releases

All release commands verify that `package.json` and `neutralino.config.json`
share the exact same version and output artifacts under `releases/` (gitignored):

```bash
npm run build          # build for current host OS
npm run build:mac      # releases/macOS/Desktop Pets.app + Desktop-Pets-<ver>-macOS-universal.dmg
npm run build:win      # releases/Windows/Desktop-Pets-<ver>-win-x64.zip (+ -setup.exe if makensis is installed)
npm run build:linux    # releases/Linux/Desktop-Pets-<ver>-linux-{x64,arm64,armhf}.tar.gz
npm run build:all      # build all platforms
```

### CLI (optional)

A Node CLI lives at [bin/cli.js](bin/cli.js) for npm installs, development, and power users:

```bash
desktop-pets run cat
desktop-pets stop
desktop-pets remove cat
desktop-pets remove --all
desktop-pets setup
desktop-pets list
desktop-pets stats
desktop-pets reset cat
desktop-pets uninstall
```

### Adding a pet pack

A pet pack is a folder under `pets/<id>/` with `pet.json` and eight horizontal
PNG sprite strips (`idle.png`, `walk-left.png`, `walk-right.png`, `sleep.png`,
`eat.png`, `play.png`, `hungry.png`, `happy.png`). Each animation specifies
`file`, `frames` (`1-120`), and `fps` (`>0-60`), where PNG width equals
`frameWidth * frames` and height equals `frameHeight`. See
[CONTRIBUTING.md](CONTRIBUTING.md) and [ARTWORK-LICENSE.md](ARTWORK-LICENSE.md)
for the full pack guide and art licensing rules.

### Project structure

```text
desktop-pets/
├── assets/                    tray and app icon
├── bin/                       CLI (bin/cli.js) and downloaded Neutralino binaries
├── docs/                      ARCHITECTURE.md and Desktop-Pets-Guide.pdf
├── packaging/windows/         NSIS installer script (installer.nsi)
├── pets/<id>/                 pet packs (pet.json + 8 PNG sprite sheets)
├── resources/                 Neutralino shell (controller, pet/stats HTML & bridges)
├── scripts/                   dev runner, ASAR writer, release builder, lint, format, smoke
├── src/                       engine, loader, store, validation, shared renderer
├── test/                      node:test test suites
├── neutralino.config.json     Neutralino config
└── package.json               version, scripts, metadata
```

## Contributing

Contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) and
[CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

## Security

Report security vulnerabilities privately following [SECURITY.md](SECURITY.md).

## License

Code is [MIT](LICENSE) © 2026 desktop-pets contributors. Bundled starter art is
original placeholder artwork released under the same MIT license (see
[ARTWORK-LICENSE.md](ARTWORK-LICENSE.md)).
