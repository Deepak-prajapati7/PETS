# Desktop Pets — User Guide

> Supported platforms: **macOS 11+** (Apple Silicon & Intel) and **Windows 10 / 11** (x64)
> Offline desktop runtime • Zero telemetry • MIT License

For the printable black-and-white manual, see [Desktop-Pets-Guide.pdf](Desktop-Pets-Guide.pdf).

---

## 1. Quick Start

### Option A — Terminal / npm (Node.js 18+, no repository clone needed)

```bash
# Run immediately without installing globally:
npx desktop-pets run cat

# Or install globally once and run anytime:
npm install -g desktop-pets
desktop-pets run cat

# Launch multiple pets together:
desktop-pets run cat dog lion elephant
```

### Option B — Desktop Installers (no Node.js or terminal required)

| Platform | Release Artifact | Install Notes |
| --- | --- | --- |
| **macOS 11+** | `Desktop-Pets-1.0.0-macOS-universal.dmg` | Drag **Desktop Pets.app** to **Applications**. First unsigned launch: right-click → **Open**. |
| **Windows 10 / 11** | `Desktop-Pets-1.0.0-win-x64-setup.exe` or `...-win-x64.zip` | Run installer wizard (or extract portable zip and open **Desktop Pets.exe**). SmartScreen: **More info → Run anyway**. |

---

## 2. Included Pets

| ID | Name | Favorite Snack | Frame / Window |
| --- | --- | --- | --- |
| `cat` | Cat | `fish` | `48×48 @ 3×` (`284×244`) |
| `dog` | Golden Retriever | `meat` | `48×48 @ 3×` (`284×244`) |
| `elephant` | Elephant | `grass` | `48×48 @ 3×` (`284×244`) |
| `lion` | Lion | `meat` | `48×48 @ 3×` (`284×244`) |

---

## 3. Controls & Interactions

- **Left-click pet:** Shows hearts and boosts happiness (wakes a sleeping pet).
- **Drag pet:** Move anywhere on screen; release to let gravity drop it back down.
- **Right-click pet:** Opens a compact 3-column menu **above the pet** (`Feed`, `Sleep` / `Wake`, `Running`, `Playing`, `Jumping`, `Stats`, `Remove pet`, `Quit`).
- **Tray / Menu-bar icon:** `Show pets` / `Hide pets`, `Always on top` toggle, `Add <pet>`, `Remove <pet>`, and `Quit Desktop Pets`.
- **Work-friendly defaults:** Pets stay at the normal desktop layer (`alwaysOnTop: false`) and run without a macOS Dock icon (`LSUIElement`) so your active apps stay in front. Toggle **Always on top** in the tray menu anytime.

---

## 4. CLI Commands

```bash
desktop-pets run <pet...>      # launch or add pets
desktop-pets remove <pet...>   # remove open pets (or --all)
desktop-pets stop              # gracefully quit all pets and save stats
desktop-pets list              # list available pet packs
desktop-pets stats             # print saved hunger & happiness
desktop-pets reset <pet>       # reset a pet's hunger & happiness to 100
desktop-pets setup             # download & SHA-256-verify runtime binary
desktop-pets uninstall         # stop pets + delete data, cache, and app bundles
```

---

## 5. Uninstall & Data Folders

### Single-Command Removal

```bash
desktop-pets uninstall
# If installed globally via npm:
desktop-pets uninstall && npm uninstall -g desktop-pets
```

### Data Locations (`applicationId`: `io.github.desktoppets.app`)

| Platform | Path |
| --- | --- |
| **macOS** | `~/Library/Application Support/io.github.desktoppets.app` |
| **Windows** | `%APPDATA%\io.github.desktoppets.app` |
