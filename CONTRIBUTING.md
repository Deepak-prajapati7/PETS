# Contributing to desktop-pets

Thanks for helping more pixel pets find a desktop. This guide covers the two
main ways to contribute: submitting a pet pack and improving the app itself.

- [Ground rules](#ground-rules)
- [Art licensing](#art-licensing)
- [Submit a new pet pack](#submit-a-new-pet-pack)
- [Pet pack checklist](#pet-pack-checklist)
- [Code contributions](#code-contributions)
- [Reporting bugs](#reporting-bugs)
- [Releasing](#releasing-for-maintainers)

## Ground rules

- Be kind and constructive. Assume good intent. The full expectations are in
  [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
- Pet art must be original or properly licensed. Never submit copyrighted
  sprites, characters, logos or artwork you do not have the right to share.
- All contributions are accepted under the project's [MIT License](LICENSE).

## Art licensing

Code is MIT; bundled art is MIT too, but the two are documented separately in
[ARTWORK-LICENSE.md](ARTWORK-LICENSE.md). In short: your own original art, art
you commissioned with MIT redistribution rights, CC0 or public-domain art are
welcome. Fan art, game sprites, brand mascots and "recolored" versions of
someone else's work are not. Confirm the license of new art in your PR.
- Keep pull requests focused. One pet pack or one feature per PR is easier to
  review than a bundle.

## Submit a new pet pack

You do not need to touch any JavaScript to add a pet. A pack is data only.

### 1. Set up the project

```bash
git clone https://github.com/Deepak-prajapati7/PETS.git
cd PETS
npm ci
npm run runtime   # fetches the Neutralino binaries into bin/ (needs network, once)
npm test
```

The unit tests need no runtime and should pass before you start. `npm run
runtime` uses the official `@neutralinojs/neu` CLI to download the binaries
pinned in `neutralino.config.json`; without them `npm run dev` cannot launch the
app.

### 2. Create the pack folder

```bash
mkdir -p pets/otter
```

Use a short lowercase id with letters, numbers, `-` or `_`: `otter`, `red-panda`,
`frog_2`. The folder name is the id users type:

```bash
node bin/cli.js run otter
```

Display names and metadata live in `pet.json`. The folder id does not need to
match the display name.

### 3. Draw the eight animations

Each state gets one horizontal PNG strip:

```text
pets/otter/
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

Rules that the loader enforces:

- All eight state files are required.
- PNG only, RGBA, transparent background.
- Every frame in a strip is the same size (`frameWidth` x `frameHeight`).
- The strip is one row: image width = `frameWidth * frames`.
- Image height = `frameHeight`.
- `frames` is between 1 and 120, `fps` greater than 0 and at most 60.

Art guidance:

- Keep the pet on the same ground line across frames. The engine aligns the
  bottom of the frame with the bottom of the window (minus `bottomPadding`).
- Draw a little transparent margin around the pet so ears, tails and paws are
  not clipped.
- `walk-left` and `walk-right` are separate sheets. Do not rely on runtime
  flipping.
- Use nearest-neighbour/pixel-perfect scaling. `scale` is 1-12; 2-4 looks good
  for 32-64 px frames.
- Idle and sleep loops should read well when looped forever. Reactions (`eat`,
  `play`, `happy`) are one-shots.
- Keep each sheet under a few hundred KB. The whole package should stay small.

A useful workflow is to copy `pets/cat` as a reference, replace the PNGs, then
adjust `pet.json`. The placeholder sheets can also be regenerated:

```bash
npm run sprites
```

### 4. Write `pet.json`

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

Notes:

- `name`, `frameWidth`, `frameHeight`, `scale` and `animations` are required.
- `description`, `author`, `version` and `bottomPadding` are optional.
- Paths in `file` are file names only. Subfolders and `../` are rejected.
- The window is sized automatically: sprite width plus walking room, and sprite
  height plus a speech-bubble area.

### 5. Validate the pack

Run the loader tests, which also check that every bundled pack has working
sheets:

```bash
npm test
```

Then launch just your pet in the foreground, where loader errors are visible:

```bash
DESKTOP_PETS_DEBUG=1 npm run dev
```

`npm run dev` opens every pack that validates and logs invalid ones to
`debug.log` in the data folder rather than crashing. To open only one pet, quit
the others from the tray, or set `DESKTOP_PETS_LAUNCH=otter` for a single run.
Once the pack validates, the detached CLI works too:

```bash
node bin/cli.js run otter

# or in a throwaway data folder, to try a fresh pet
DESKTOP_PETS_DATA_DIR=/tmp/otter-test node bin/cli.js run otter
```

The detached CLI gives the terminal back, so use `npm run dev` while debugging
a pack.

### 6. Exercise every state

Right-click the pet to open its menu and try every action:

- **Feed** - watch the pack's own food (meat, fish, grass or seeds) drop, the walk to it, and the eat/happy animations.
- **Sleep / Wake** - check the sleep loop and the Zzz effect.
- **Running** - the pet should sprint across the screen, then settle back to idle.
- **Playing** - watch the chase, then drag the ball around yourself.
- **Jumping** - the pet should hop off the ground and land with a happy bounce.
- **Click the pet** - hearts and the happy reaction.
- **Drag the pet** - pick it up, drop it, and make sure it falls to the floor.

To preview the hungry state, launch with a temporary data folder, quit, edit the
saved stats, and relaunch:

# quit the pet, then edit /tmp/otter-test/state.json -> "hunger": 10, then run
# the same command again

Check the pet at 100% scale on your own display and, if possible, on another
platform. Transparency and click-through are platform-specific; see the
platform notes in the README.

### 7. Open the pull request

Include:

- The new `pets/<id>/` folder.
- A short description of the pet and its personality.
- A screenshot or short GIF of it on a desktop, if you can.
- The platforms you tested (Windows, macOS, Linux).
- Confirmation that the art is original or licensed for MIT distribution.

In the PR description, mention any animation quirks reviewers should know about.

## Pet pack checklist

Copy this into your PR:

```markdown
- [ ] Folder id is lowercase and URL/CLI friendly
- [ ] `pet.json` has all eight animations
- [ ] PNGs are horizontal strips with the documented dimensions
- [ ] Transparent backgrounds, consistent ground line
- [ ] `npm test` passes
- [ ] Feed, play, sleep, hungry, click and drag tested
- [ ] Art is original or licensed for MIT distribution
- [ ] README/description text is included in `pet.json`
```

## Code contributions

Useful areas:

- Behavior polish in `src/pet-engine.js` (keep it free of Electron and DOM).
- Window handling, click-through, tray and menus in `resources/controller.js`.
- Rendering and interactions in `src/renderer/` (shared by both shells).
- Pet validation and helpful error messages in `src/pet-loader.js`.
- Persistence and migrations in `src/store.js`.
- CLI ergonomics in `bin/cli.js`.
- Tests in `test/`.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for how the processes, IPC and
persistence fit together. `src/main.js`, `src/preload.js` and
`src/stats-preload.js` are the retired Electron shell, kept only for `npm run
smoke`; do not add features there.

Guidelines:

- Plain JavaScript, CommonJS, Node 18+ syntax.
- Keep the engine pure and deterministic where possible; inject time and
  randomness instead of adding hidden global state.
- Add or update a unit test for behavior changes. Tests use `node:test`; run
  them with `npm test`.
- Run `npm run dev` for anything that touches windows, the tray, drag or IPC:
  the Neutralino APIs cannot be unit tested. `npm run smoke` drives the shared
  renderer through the Electron dev shell and captures screenshots; it is only
  useful for renderer work and needs the devDependencies installed.
- Do not add a framework or a runtime dependency without discussing it in an
  issue first. The app intentionally has **zero runtime dependencies**; the CLI
  and tests are plain Node, and the app is a Neutralino shell.
- Keep security defaults: strict CSP, `contextIsolation: true`, `sandbox: true`,
  `nodeIntegration: false` in the Electron dev shell, a narrow bridge API, an
  action allowlist, validated coordinates and no remote content.
- Match the existing style: small functions, comments that explain why, no dead
  code. `npm run lint` and `npm run format:check` enforce the mechanical parts.

Run the checks before opening a PR:

```bash
npm test
npm run lint
npm run format:check
```

## Reporting bugs

Open an issue with:

- What you expected and what happened.
- Your OS and version, Node version and `desktop-pets --version`.
- Whether the pet was installed from npm or run from a clone.
- The terminal output, including pet loader errors.
- A screenshot if it is a rendering/transparency problem.

For Linux rendering issues, mention your desktop environment, compositor and
whether you are on X11 or Wayland. That determines whether the problem is in
the app or the transparency stack.

Please do not include your `state.json` contents or personal paths unless they
are needed; they are stored locally and are not required for most bug reports.

## Releasing (for maintainers)

1. Update `version` in `package.json` and `neutralino.config.json`, and write
   release notes.
2. Run `npm test`, `npm run lint` and `npm run format:check`.
3. Make sure the runtime binaries are present (`npm run runtime`), then build
   the archives:
   ```bash
   npm run pack -- --all
   ```
4. Extract one archive and launch it before publishing anything.
5. Tag the release in git and attach the archives from `dist/` to a GitHub
   release with the highlights. They are not committed: `dist/` is ignored.

The npm package is not the distribution channel (it cannot carry seven
platform binaries); it ships only the CLI. Do not publish to npm unless that
story changes.

## License

By contributing, you agree that your contribution (code and original art) is
licensed under the [MIT License](LICENSE). Art terms are described in
[ARTWORK-LICENSE.md](ARTWORK-LICENSE.md).
