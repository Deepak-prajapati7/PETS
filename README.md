# desktop-pets

Animated pixel pets that live along the bottom of your desktop. They wander, nap,
get hungry, eat snacks, and chase a ball you can drag around with your cursor.

Cross-platform (Windows, macOS, Linux), data-driven pet packs, and a start in
two commands:

```bash
npm install -g github:Deepak-prajapati7/PETS
desktop-pets run cat
```

![MIT license](https://img.shields.io/badge/license-MIT-blue)

## Features

- **One pet window per pet** - frameless, transparent, always on top and hidden
  from the taskbar. Clicks on transparent pixels pass straight through to the
  desktop; only the pet itself is clickable.
- **Animated sprite sheets** - eight states: `idle`, `walk-left`, `walk-right`,
  `sleep`, `eat`, `play`, `hungry`, `happy`.
- **A behavior state machine** - every few seconds the pet picks a new action,
  walks along the bottom of the screen, flips at the edges, sits, naps, and
  reacts to being picked up and dropped.
- **Hunger and happiness** - stats decay over time, are saved between launches,
  and apply gentle offline decay when you come back.
- **Pet-specific food** - each pet has its own snack: elephants eat grass,
  the golden retriever and the lion eat meat, the cat eats fish.
- **Break reminders** - after 50 minutes of continuous screen time every pet
  suggests a break, and repeats the nudge until you actually step away.
- **Interactions** - right-click a pet to open its action menu (Feed, Sleep,
  Wake, Running, Playing, Jumping, Stats, Remove pet, Quit); click for hearts;
  drag the pet anywhere on screen and it falls back to the bottom; drag the play
  ball while the pet chases it.
- **Live stats card** - Stats opens a small card above the pet with animated
  hunger and happiness bars, its current activity and a mood line.
- **Tray app** - Show/Hide pets, Add pet and Quit from the system tray.
- **Multiple pets** - `desktop-pets run cat dog` gives each pet its own window
  and its own saved stats.
- **Pet packs** - add a folder with a `pet.json` and PNG sprite sheets. No code
  changes required; the starter cat, dog, elephant and lion are included.
- **Private by design** - no accounts, telemetry, network calls or remote code.
  Everything runs locally with `contextIsolation`, a sandboxed renderer and a
  small preload bridge.

## Requirements

- Node.js 18 or newer. The CLI and app code target Node 18; Electron's own
  installer package may prefer a newer Node, so Node 22+ is recommended if the
  first-run Electron download gives you trouble.
- A desktop session with a compositor/window manager.
- About 250 MB of disk space for Electron and the app. Electron ships its
  whole Chromium build, so the runtime is nearly all of that; `npm install`
  automatically deletes the UI languages other than English, Chrome's unused
  starter app and Electron's installer-only packages (about 35 MB on macOS and
  more on Windows). Set `DESKTOP_PETS_FULL_ELECTRON=1` before installing to keep
  the full runtime, or run `npm run trim` by hand afterwards.

The first `run` downloads the Electron runtime (roughly 100-120 MB) and may take
a minute. Later launches start immediately.

## Install and run

Install it globally straight from GitHub, then launch a pet:

```bash
npm install -g github:Deepak-prajapati7/PETS
desktop-pets run cat
```

More pets:

```bash
desktop-pets run cat dog
```

This needs Node.js 18+ and `git` on the PATH. The package is not published on
npm yet, so `npx desktop-pets ...` will not work for other people - use the
global install above. The first `run` downloads the Electron runtime, which takes
a minute on a fresh machine.

Four pets ship with the package: `cat`, `dog` (a golden retriever), `elephant` and
`lion`. Each has a favorite food: cat eats fish, the dog and lion eat meat,
elephant eats grass.
Start any one of them with its id:

| Pet | Command | Food |
| --- | --- | --- |
| Cat | `desktop-pets run cat` | Fish |
| Golden Retriever (`dog`) | `desktop-pets run dog` | Meat |
| Elephant | `desktop-pets run elephant` | Grass |
| Lion | `desktop-pets run lion` | Meat |

Mix them however you like - pass several ids in one command:

```bash
desktop-pets run cat dog
desktop-pets run elephant lion
desktop-pets run cat dog elephant lion
```

Reinstall with the same `npm install -g github:...` command to pick up updates.

The command returns immediately. Electron runs detached in the background, so
you can keep using the terminal. Quit from the tray icon or by right-clicking
a pet and choosing **Quit**.

### Commands

| Command | What it does |
| --- | --- |
| `desktop-pets run <pet...>` | Launch one or more pets in the background |
| `desktop-pets list` | List installed pet packs |
| `desktop-pets stats` | Show saved hunger and happiness |
| `desktop-pets reset <pet>` | Reset a pet to full hunger and happiness |
| `desktop-pets --help` | Show help |
| `desktop-pets --version` | Print the version |

`desktop-pets help`, `-h` and `-v` work as aliases too. All of these run from the
global install shown above.

### Run from a source checkout

Start the app from the repository root in a terminal:

```bash
npm run dev
```

Press **Ctrl+C** to stop it: the runner terminates the controller and every pet
window, so nothing is left running. From a second terminal (or on Windows,
where Ctrl+C does not reach every child process) use:

```bash
npm run stop
```

`npm run stop` works on macOS, Linux and Windows.

Examples for every bundled pet:

```bash
# launch one pet
desktop-pets run cat
desktop-pets run dog
desktop-pets run elephant
desktop-pets run lion

# launch several at once
desktop-pets run cat dog
desktop-pets run elephant lion
desktop-pets run cat dog elephant lion

# inspect and manage them
desktop-pets list
desktop-pets stats
desktop-pets reset cat
desktop-pets reset dog
desktop-pets reset elephant
desktop-pets reset lion

# help and version
desktop-pets --help
desktop-pets --version
```

The same commands work from the global install, for example `desktop-pets list`
or `desktop-pets reset lion`.

Running `run dog` while the app is already open adds the dog to the existing
process instead of starting a second tray icon. The same pet is never opened
twice at once.

## Using your pets

| Interaction | Result |
| --- | --- |
| **Click the pet** | A burst of hearts and a happy reaction |
| **Drag the pet** | Pick it up anywhere on screen; release and it falls back to the bottom |
| **Right-click the pet** | Open the action menu for that pet |
| **Feed** | Drops that pet's food into its window (cat: fish, dog (golden retriever)/lion: meat, elephant: grass); it walks over and eats it, hunger +35 |
| **Sleep / Wake** | Sleep naps and slows stat decay; Wake brings the pet back; clicking a sleeping pet also wakes it |
| **Running** | The pet sprints across the screen for a burst, then settles back to idle |
| **Playing** | A ball bounces around, the pet chases it, happiness increases; drag the ball yourself to tease it |
| **Jumping** | The pet hops in place with a happy bounce |
| **Stats** | Open a live card with hunger and happiness bars; it follows the pet and updates as you watch |
| **Remove pet** | Remove that pet from the desktop; its stats stay saved, and the tray's Add pet brings it back |
| **Tray: Show/Hide pets** | Hide every pet without quitting |
| **Tray: Add pet** | Open another installed pet |
| **Tray: Quit** | Save stats and exit |

### Break reminders

The pets watch how long you have been at the screen. After 50 minutes without a
pause they pop up a bubble with a gentle break suggestion, and repeat it every
30 minutes while you keep going. Five idle minutes of keyboard and mouse count
as a break and restart the clock, so a walk or a coffee counts. The reminder
never changes stats, wakes a sleeping pet or interrupts eating and play.

### Stats

The right-click **Stats** card shows the current activity, both bars and a mood
line without stopping the pet. `desktop-pets stats` prints the saved values
from the terminal instead.

Hunger and happiness are both `0-100`.

- Awake hunger decays about 1 point every 40 seconds; happiness about 1 point
  every 70 seconds. Sleeping slows both by 80%.
- Hunger below 30 makes the pet look hungry, occasionally play its hungry
  animation, and show a small speech bubble.
- Feeding adds 35 hunger, and the snack is the pet's own food: fish for the
  cat, meat for the golden retriever and lion, grass for the elephant. Playing adds
  happiness, jumping gives a tiny boost, and petting gives another.
- Stats are saved every 15 seconds and on quit. After the app was closed, the
  pet loses at most 55 hunger and 45 happiness, based on elapsed time and capped
  at 7 days. Stats never go below zero - pets cannot die.

Saved data lives in:

| Platform | Location |
| --- | --- |
| macOS | `~/Library/Application Support/desktop-pets/state.json` |
| Windows | `%APPDATA%\desktop-pets\state.json` |
| Linux | `${XDG_CONFIG_HOME:-~/.config}/desktop-pets/state.json` |

Set `DESKTOP_PETS_DATA_DIR` to use a different folder. This is handy for trying
a pet with fresh stats:

```bash
DESKTOP_PETS_DATA_DIR=/tmp/my-pets desktop-pets run cat
```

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
the app validates the pack on load, lists it in the tray, and starts it.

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
| `frameWidth`, `frameHeight` | Size of one frame in the sprite sheet, in pixels |
| `scale` | Display scale; `3` turns a 48x48 frame into a 144x144 sprite |
| `bottomPadding` | Gap between the pet and the bottom of its window (default `8`) |
| `food` | Snack dropped on Feed: `meat`, `fish`, `grass` or `seeds` (default `meat`) |
| `animations` | One entry per required state |

Each animation needs:

- `file` - a PNG in the same folder, horizontal strip of frames.
- `frames` - number of frames in the strip. The image width **must** equal
  `frameWidth * frames`, and its height must equal `frameHeight`.
- `fps` - playback speed. Fractions such as `1.5` are allowed.

All eight state names are required. Sprite sheets should have a transparent
background and keep the pet on the same ground line in every frame. The engine
starts each animation at frame 0 and loops it.

`walk-left.png` and `walk-right.png` are separate sheets, so no runtime
mirroring is needed - draw the pet facing the direction of travel.

The starter art is generated by:

```bash
npm run sprites
```

You can replace any PNG (or the whole pack) with real art; the engine only reads
`pet.json`. The generator is a convenient reference and a way to create new
placeholder packs. See [CONTRIBUTING.md](CONTRIBUTING.md) for the PR checklist.

## Platform notes

### Windows

- Works on Windows 10 and 11. The pet window is excluded from the taskbar.
- Transparency and click-through use a polling alpha hit test; the cursor is
  checked about every 45 ms, so a click in the first few milliseconds of moving
  onto the pet can pass through. This is intentional and keeps the desktop
  usable.
- The tray icon lives in the notification area. Left-click toggles pets;
  right-click opens the menu.

### macOS

- The Dock icon is hidden; the app lives in the menu bar with the pet windows
  above normal windows. The pet windows request visibility on every Space,
  including full-screen spaces.
- Normal play needs no special permissions. The smoke test captures only its own
  windows, not the screen.
- Quit from the tray menu or a pet's context menu.

### Linux

- **Transparency requires a compositing window manager.** GNOME, KDE Plasma and
  most modern desktops composite by default; minimal X11 setups without a
  compositor will show a black or opaque window behind the pet. Install and run
  a compositor (for example `picom`) if needed.
- **Wayland** transparency and click-through depend on the compositor and
  Electron's Wayland support. If pets render as an opaque rectangle or clicks
  do not pass through, log in with an X11/XWayland session or try a different
  compositor. This is an upstream platform limitation, not a pet setting.
- **Tray icons** on GNOME need an AppIndicator extension such as
  `gnome-shell-extension-appindicator`. On distributions without a tray, use a
  pet's right-click **Quit** menu instead.
- **Break reminders** read the system idle time from Electron's `powerMonitor`.
  Some Wayland compositors report no idle time, which turns the reminders off
  for that session; an X11/XWayland session restores them.
- Electron's usual Linux runtime libraries are required (`libnss3`,
  `libatk-bridge2.0-0`, `libgtk-3-0`, etc.). Most desktop distributions already
  have them.
- Running as root or in a container may require `--no-sandbox`, which
  `desktop-pets` does not add automatically for security reasons.

### Multi-monitor

Pets spawn on the primary display's work area and walk within it. They avoid the
taskbar/Dock because the work area is used, not the full screen. Per-display
pets are on the roadmap.

## Troubleshooting

**The command returned immediately and no pet appeared.**
That is expected: Electron is detached. Check your menu bar / system tray and
use **Show pets**. If the tray icon is missing on Linux, see the platform notes.

**No pets are listed.**
Run `desktop-pets list` and check that the npm package installed the `pets/`
folder. If you are developing locally, run `npm run sprites` to generate the
starter art.

**The pet is running but the stats reset did not apply.**
`desktop-pets reset cat` writes the state file, but a running app keeps its
in-memory stats and saves them again. Quit and relaunch the pet after resetting.

**A pet pack does not appear.**
The loader validates `pet.json`, required animations, PNG headers and frame
counts. The CLI detaches the app, so its logs are not visible; run
`npm start -- --pets <id>` in a terminal to see loader errors, or run `npm test`
after adding the pack. Restart the app after installing a new pack so the tray
menu is rebuilt.

**I want to start over.**
```bash
desktop-pets reset cat
rm -rf "$HOME/Library/Application Support/desktop-pets"   # macOS
```

## Development

```bash
git clone https://github.com/Deepak-prajapati7/desktop-pets.git
cd desktop-pets
npm install
npm run sprites
npm start -- --pets cat dog

npm test        # engine, persistence and pet-loader unit tests
npm run smoke   # launches real Electron windows, feeds/plays, captures screenshots
npm run pack    # compressed release archives in dist/ (add -- --all for every platform)
```

`npm run pack` writes `dist/desktop-pets-<platform>.tar.gz` containing just the
runtime binary, config, `resources/`, `src/`, `pets/` and `assets/`. A single
platform is about 1 MB compressed (2.8 MB uncompressed); all seven platforms
together are about 8.3 MB.

The break reminder timings live in the `BREAK` object at the top of
`src/main.js` (50 minutes of use, repeat every 30 minutes, 5 idle minutes to
reset the clock, 20 second poll). Change them there; the engine itself only
shows the bubble via `PetEngine.remind()`.

`npm run smoke` prints a temp folder containing `idle-cat.png`, `idle-dog.png`,
`food.png`, `feeding.png`, `feeding-right.png`, `playing.png`, `sleeping.png`,
`hungry.png`, `happy.png`, `stats.png` and a JSON state report. It uses a throwaway data folder, so it will
not touch your saved pets.

### Project structure

```text
desktop-pets/
├── package.json
├── bin/
│   └── cli.js
├── src/
│   ├── main.js              Electron windows, tray, menus, drag, hit testing
│   ├── preload.js           contextBridge API for the sandboxed renderer
│   ├── stats-preload.js     narrow preload for the stats card window
│   ├── pet-engine.js        Stats + state machine (no Electron, fully testable)
│   ├── pet-loader.js        pet.json validation and pack discovery
│   ├── store.js             Atomic JSON persistence and offline decay
│   └── renderer/
│       ├── index.html
│       ├── renderer.js
│       ├── styles.css
│       ├── stats.html       live hunger/happiness card
│       ├── stats.js
│       └── stats.css
├── pets/
│   ├── cat/
│   ├── dog/
│   ├── elephant/
│   └── lion/
├── scripts/
│   ├── generate-placeholder-sprites.js
│   └── smoke.js
├── test/
│   ├── pet-engine.test.js
│   ├── pet-loader.test.js
│   └── store.test.js
├── assets/
│   └── tray-icon.png
├── README.md
├── CONTRIBUTING.md
└── LICENSE
```

The engine is intentionally free of Electron and DOM code. It owns behavior,
physics and stats; the main process applies window positions and click-through;
the renderer draws snapshots. This is what makes the game rules easy to test.

### Desktop cost

Pets are meant to sit on a desktop for hours, so idling is close to free:

- the simulation runs at 25 steps per second, and a pet only moves its window
  when the rounded position actually changes;
- the main process sends a snapshot only when something visible changed (state,
  sprite offset, bubble, food, ball), so a sitting pet sends no IPC at all;
- the renderer draws on the next sprite frame (3-8 per second) instead of
  requesting 60 animation frames per second;
- the hover scan only reruns when the cursor or a pet moved, and it is skipped
  entirely while the pets are hidden from the tray.

Keep that in mind when adding per-frame work: anything running every tick is
multiplied by every open pet and every display refresh.

### Publishing to npm

```bash
npm login
npm test
npm run smoke
npm publish --dry-run   # inspect exactly which files will ship
npm publish
```

`prepublishOnly` runs the unit tests before every publish, so a broken engine
cannot be shipped by accident.

Only `bin/`, `src/`, `pets/`, `assets/`, `scripts/` and the docs are published
thanks to the `files` field. Tests and local smoke output are not part of the
package.

## Roadmap

- [ ] More starter pet packs (rabbit, fox, frog, panda)
- [ ] Accessories: hats, beds, toys and seasonal skins
- [ ] Per-display pets and walking across monitors
- [ ] Drag-to-feed and a snack inventory
- [ ] Pet-to-pet interactions when windows meet
- [ ] Optional sound effects with a mute switch
- [ ] A community pet-pack gallery and `desktop-pets install <pack>`
- [ ] Auto-update checks and signed platform builds
- [ ] Reduced-motion and scale accessibility settings
- [ ] More tests for window hit testing and tray behavior

## Contributing

Pet packs, bug reports and code contributions are welcome. Read
[CONTRIBUTING.md](CONTRIBUTING.md) for the step-by-step pet pack guide and PR
checklist. By contributing you agree your work is licensed under the MIT
License.

## License

[MIT](LICENSE) © 2026 desktop-pets contributors
