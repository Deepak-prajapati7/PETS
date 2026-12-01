# Architecture

This document describes how desktop-pets actually works today. It is written
against the code in `resources/`, `src/`, `bin/` and `scripts/`, not against
an aspirational design.

## Runtime architecture

```text
release archive
└── desktop-pets (launcher)  ->  Neutralino runtime binary (one per platform)
                                    |
                                    v
                            resources/controller.html
                            resources/controller.js          <- app lifecycle
                                    |
              +---------------------+----------------------+
              |                     |                      |
        ipc.json / inbox       os.spawnProcess        os.setTray
              |                     |                      |
              v                     v                      v
      pet windows (one       stats card window      tray menu
      process each)          (stats.html)
      pet.html + bridge-pet.js
      + src/renderer/renderer.js
              |
              v
      src/pet-engine.js  <-  src/pet-loader.js  <-  pets/<id>/pet.json
```

There is exactly one production runtime: **Neutralino**. The packaged app is a
Neutralino binary plus the `resources/` shell; each window is its own OS
process.

**Electron is not part of the shipping app.** `src/main.js`, `src/preload.js`
and `src/stats-preload.js` are the original Electron shell. They are kept as a
development-only harness because `npm run smoke` uses them to drive the shared
renderer with real Chromium windows. Nothing in `bin/`, `resources/` or the
release archive loads Electron, and Electron is a `devDependency`.

## Processes and responsibilities

| Piece | Where | Responsibility |
| --- | --- | --- |
| Launcher | archive `desktop-pets` / `desktop-pets.cmd` | `cd` into the archive and run the runtime with `--load-dir-res` |
| CLI | `bin/cli.js` | `run`, `remove`, `stop`, `list`, `stats`, `reset`; starts the runtime detached or sends add/remove requests to the active controller |
| Controller | `resources/controller.js` | app lifecycle: discovers packs, spawns pet windows, owns the engine instances, tray, break reminders, persistence, quit |
| Pet window | `resources/pet.html` + `js/bridge-pet.js` | one per pet; renders snapshots, menus, drag, click-through, and forwards actions |
| Stats card | `resources/stats.html` + `js/bridge-stats.js` | small read-only window with live bars |
| Renderer | `src/renderer/renderer.js` + `styles.css` | canvas drawing, sprite animation, food/ball/hearts, pointer handling (shared by both shells) |
| Engine | `src/pet-engine.js` | stats, behavior state machine, physics, food, ball. No DOM, no Electron, injected time |
| Loader | `src/pet-loader.js` | pack discovery, `pet.json` validation, PNG header checks, limits |
| Store | `src/store.js` | `state.json` load/save, atomic writes, corruption handling, offline decay |
| Module shim | `resources/js/modules.js` | loads the CommonJS `src/*.js` files inside the Neutralino webview (no `require` there) |
| Scripts | `scripts/` | dev runner (`run-app.js`), packager (`package.js`), sprite generator, lint, format, smoke test |

### Why the controller exists

Neutralino has no main process in the Electron sense and no IPC between
windows. The controller is a small, always-on window that plays that role. It
is transparent and 1x1 and tucked into the bottom-right corner. It cannot be
hidden: measured, Neutralino throttles timers in hidden windows from ~23 Hz to
~1 Hz, which would freeze pet behavior.

## IPC

Neutralino gives windows no message bus, so the shell uses files in the data
folder and a fast poll:

```text
controller                                   pet window
   |  write ipc.json (whole world state)  <---- no writes
   |  read inbox-<pet>.jsonl              <---- append JSON lines
```

- `ipc.json` holds the position, animation, bubble, food and ball for every pet
  plus a `beat` counter. The controller rewrites it only when something
  changes, and appends a heartbeat so windows can tell a slow frame from a dead
  controller.
- `inbox-<pet>.jsonl` is append-only. Pet windows write `{"type": "feed"}` and
  friends; the controller drains and truncates it ~16 times a second.
- `control.jsonl` accepts terminal requests to add pets, remove selected pets,
  remove every pet, show pets, or quit the app. Pet IDs are validated again by
  the controller before a window is created or removed.
- `init.json` carries the validated pet config and the asset URLs the window
  needs at boot; `running.json` records the open pet ids so a restart reopens
  the same set.
- Windows are closed with `app.killProcess()`; `app.exit()` would take the whole
  app down. Quit sends `{"type": "quit"}` through an inbox.

The Electron dev shell uses real `ipcMain`/`ipcRenderer` channels with the same
names (`pet:init`, `pet:action`, `pet:state`, `pet:ball-move`,
`pet:ball-release`, `pet:stats`, `pet:stats-close`). Both shells validate the
same action allowlist (`feed`, `run`, `jump`, `play`, `toggle-sleep`, `pet`,
`drag-start`, `drag-end`, `ball-grab`, `ball-release`, `context-menu`) and
reject non-finite or absurd coordinates.

## A pet, from disk to pixels

```text
pets/cat/pet.json
   │  pet-loader.loadPet(id)         validate fields, file names, frames, fps,
   │                                 PNG header size, size/pixel limits
   v
pet config { id, name, animations, frameWidth, scale, food, directory }
   │  pet-loader.getWindowSize(pet)  sprite + bubble + walking room
   v
controller.createPetWindow()
   │  new PetEngine({ pet, stats, windowSize, bounds })   engine instance
   │  Neutralino.os.spawnProcess(... --url=/resources/pet.html)
   │  write init.json (config + asset URLs + first snapshot)
   v
pet window boots
   │  bridge-pet.js reads init.json, sets up the menu and drag
   │  renderer draws from snapshots: sprite sheet, frame index, bubble, food
   v
every animation frame the renderer picks the sprite for the current state
every 40 ms the controller's engine ticks; changes are published in ipc.json
```

Sprite URLs are `file` URLs into the pack folder; they are data only. Packs are
never evaluated as code and cannot point outside their own folder.

## Persistence

`store.js` owns `state.json`:

```json
{ "version": 1, "pets": { "cat": { "hunger": 82.4, "happiness": 90, "updatedAt": 1700000000000 } } }
```

- Writes are atomic: a per-process temp file, then `rename`, with a
  remove-and-retry fallback for Windows file locks and a temp cleanup on error.
- A corrupt file is moved to `state.json.corrupt-<timestamp>`, at most three are
  kept, and the app continues with empty stats rather than crashing.
- `normalizeState`/`normalizeEntry` clamp values, drop unknown pets and stamp a
  missing `updatedAt`, so a hand-edited or truncated file still loads.
- `MIGRATIONS` is the hook for schema changes: add `1: migrateV1ToV2`, bump
  `STATE_VERSION`, and old files are upgraded on load.
- Offline decay is applied when a pet loads, capped at 7 days and at 55/45
  points, so a long absence is forgiving.

The app itself saves every 15 seconds and on quit; the CLI writes the same file
directly, which is why `reset` asks you to restart a running pet.

## How a change should be made

- Behavior, stats or physics: `src/pet-engine.js` plus a `node:test` case. Keep
  it free of DOM/Electron and pass time in.
- Pack validation or limits: `src/pet-loader.js` plus `test/pet-loader.test.js`.
- Persistence or migrations: `src/store.js` plus `test/store.test.js`.
- IPC shape: both `resources/js/bridge-*.js` and `src/preload.js`/
  `src/main.js`, keeping the action allowlist in sync.
- Anything visual: `src/renderer/` (shared) and `resources/pet-menu.css`.
- Window, tray or process handling: `resources/controller.js`, then verify with
  a real launch (`npm run dev`) because the Neutralino APIs cannot be unit
  tested here.
