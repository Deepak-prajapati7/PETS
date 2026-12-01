'use strict';

/**
 * Electron main process for desktop-pets.
 *
 * Each pet gets its own frameless, transparent, always-on-top BrowserWindow.
 * The window follows the engine's world position; the renderer draws sprites.
 * Transparent pixels let clicks pass through: the main process polls the
 * cursor, hit-tests the sprite's actual alpha mask (or the play ball), and
 * toggles setIgnoreMouseEvents accordingly. Dragging is handled here so the
 * cursor can leave the little window without losing the drag.
 */

const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { pathToFileURL } = require('node:url');
const {
  app,
  BrowserWindow,
  Menu,
  Tray,
  ipcMain,
  nativeImage,
  powerMonitor,
  screen,
  dialog,
} = require('electron');

const { PetEngine } = require('./pet-engine');
const store = require('./store');
const { listPets, loadPet, getWindowSize } = require('./pet-loader');

const APP_ROOT = path.join(__dirname, '..');
const PRELOAD_PATH = path.join(__dirname, 'preload.js');
const RENDERER_PATH = path.join(__dirname, 'renderer', 'index.html');
const STATS_PRELOAD_PATH = path.join(__dirname, 'stats-preload.js');
const STATS_RENDERER_PATH = path.join(__dirname, 'renderer', 'stats.html');
const TRAY_ICON_PATH = path.join(APP_ROOT, 'assets', 'tray-icon.png');
const SMOKE = process.env.DESKTOP_PETS_SMOKE === '1';

// The stats card is a small always-on-top window that follows its pet. The
// size is fixed so it never covers more of the desktop than the card itself.
const STATS_SIZE = Object.freeze({ width: 288, height: 152 });

// 25 simulation steps per second is plenty for sprites that animate at 3-8
// fps, and it keeps weak machines from spending all their time in IPC.
const BEHAVIOR_INTERVAL_MS = 40;
const HOVER_INTERVAL_MS = 60;

// Break nudges: a long uninterrupted stretch at the screen makes every pet
// suggest a pause. Five quiet minutes of keyboard/mouse count as a break and
// restart the clock, so the reminder is about continuous use, not uptime.
const BREAK = Object.freeze({
  reminderAfterMs: 50 * 60 * 1000,
  idleResetSeconds: 300,
  repeatMs: 30 * 60 * 1000,
  pollMs: 20000,
  bubbleMs: 9000,
});

const BREAK_MESSAGES = Object.freeze([
  'Time for a break!',
  'Stretch your legs!',
  'Look away from the screen for a minute.',
]);

/** @type {Map<string, object>} pet id -> entry */
const entries = new Map();
const smokeErrors = [];

let tray = null;
let behaviorTimer = null;
let hoverTimer = null;
let saveTimer = null;
let dragState = null;
let lastHoverKey = '';
let statsWindow = null;
let statsPetName = null;
let breakTimer = null;
let continuousActiveSince = null;
let lastBreakReminderAt = 0;
let hidden = false;
let quitting = false;
let startupComplete = false;
let pendingPetRequests = [];

// ---------------------------------------------------------------------------
// Single instance: `desktop-pets run dog` while cat is already running should
// add the dog to the existing app instead of starting a second tray icon.
// ---------------------------------------------------------------------------

const hasLock = app.requestSingleInstanceLock();

if (!hasLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    const requested = getRequestedPets(argv);
    if (!startupComplete) {
      pendingPetRequests.push(...requested);
      return;
    }
    if (requested.length) addPets(requested);
    showPets();
  });

  app.on('window-all-closed', () => {
    // Keep the tray app alive. Quit lives in the tray and pet context menus.
  });

  app.on('activate', () => {
    if (entries.size) showPets();
  });

  app
    .whenReady()
    .then(start)
    .catch((error) => {
      console.error('[desktop-pets] failed to start:', error);
      app.exit(1);
    });
}

async function start() {
  app.setName('desktop-pets');
  Menu.setApplicationMenu(null);
  if (process.platform === 'darwin' && app.dock) app.dock.hide();

  store.configure(process.env.DESKTOP_PETS_DATA_DIR || app.getPath('userData'));
  setupIpc();
  createTray();

  const requested = getRequestedPets(process.argv);
  let initial = requested;

  if (initial.length === 0) {
    const { pets } = listPets();
    if (pets.length === 0) {
      failStart('No pets found. Expected pet packs in the "pets" folder.');
      return;
    }
    initial = [(pets.find((pet) => pet.id === 'cat') || pets[0]).id];
  }

  const added = addPets(initial);
  if (added === 0) {
    failStart('Could not start any pets. See the terminal output for details.');
    return;
  }

  startTimers();
  startupComplete = true;

  // Keep pets on screen when the work area changes (resolution, Dock, monitor),
  // instead of stranding a window outside the new desktop.
  screen.on('display-metrics-changed', refreshBounds);
  screen.on('display-removed', refreshBounds);

  if (pendingPetRequests.length) {
    addPets(pendingPetRequests);
    pendingPetRequests = [];
  }

  app.on('before-quit', shutdown);

  // A detached app has no terminal, but a deliberate `kill` should still save.
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => app.quit());
  }

  if (SMOKE) runSmokeTest();
}

function failStart(message) {
  console.error(`[desktop-pets] ${message}`);
  if (!SMOKE) dialog.showErrorBox('desktop-pets', message);
  app.exit(1);
}

// ---------------------------------------------------------------------------
// Pet lifecycle
// ---------------------------------------------------------------------------

function addPets(names) {
  let added = 0;

  for (const rawName of names) {
    const name = String(rawName || '').trim();
    if (!name || entries.has(name)) continue;

    let pet;
    try {
      pet = loadPet(name);
    } catch (error) {
      console.error(`[desktop-pets] ${error.message}`);
      continue;
    }

    const windowSize = getWindowSize(pet);
    const bounds = screen.getPrimaryDisplay().workArea;
    const loaded = store.loadPetStats(name);

    if (loaded.saved) {
      const minutes = Math.round(loaded.elapsedMs / 60000);
      console.log(
        `[desktop-pets] ${pet.name}: applied offline decay for ${minutes} minute(s) ` +
          `(hunger ${Math.round(loaded.stats.hunger)}, happiness ${Math.round(loaded.stats.happiness)})`
      );
    }

    const engine = new PetEngine({ pet, stats: loaded.stats, windowSize, bounds });
    engine.x = findSpawnX(engine.x, windowSize, bounds);
    const entry = {
      name,
      pet,
      engine,
      windowSize,
      win: null,
      ready: false,
      interactive: false,
      masks: new Map(),
      // Cached last values keep the loop from touching the window or the
      // renderer when nothing visible changed.
      lastPosition: { x: Math.round(engine.x), y: Math.round(engine.y) },
      lastSentSignature: null,
      readyPromise: null,
      resolveReady: null,
    };

    createPetWindow(entry);
    entries.set(name, entry);
    added += 1;
  }

  // A pet added under a still cursor must get its hover state on the next
  // scan instead of waiting for the mouse to move.
  lastHoverKey = '';
  rebuildTrayMenu();
  return added;
}

/**
 * Place a new pet in a free horizontal slot around the center. Without this,
 * every pet starts at the same point and hides behind the one above it.
 */
function findSpawnX(defaultX, windowSize, bounds) {
  const width = windowSize.width;
  const maxX = bounds.x + bounds.width - width;
  const occupied = [...entries.values()].map((entry) => entry.engine.x);
  // Gap between window left edges so whole windows stay clear of each other.
  // Using a fraction of the width made pets spawn stacked on top of one another.
  const minimumGap = width + 16;
  const step = width + 16;

  // The first pet belongs in the middle; later pets fan out around it.
  if (occupied.every((x) => Math.abs(x - defaultX) >= minimumGap)) {
    return Math.round(Math.min(maxX, Math.max(bounds.x, defaultX)));
  }

  for (let ring = 1; ring <= 12; ring += 1) {
    for (const candidate of [defaultX + ring * step, defaultX - ring * step]) {
      if (candidate < bounds.x || candidate > maxX) continue;
      if (occupied.every((x) => Math.abs(x - candidate) >= minimumGap)) {
        return Math.round(candidate);
      }
    }
  }

  return Math.round(Math.min(maxX, Math.max(bounds.x, defaultX)));
}

function createPetWindow(entry) {
  const { width, height } = entry.windowSize;

  const win = new BrowserWindow({
    width,
    height,
    x: Math.round(entry.engine.x),
    y: Math.round(entry.engine.y),
    useContentSize: true,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    acceptFirstMouse: true,
    show: false,
    webPreferences: {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
      spellcheck: false,
    },
  });

  entry.win = win;
  entry.readyPromise = new Promise((resolve) => {
    entry.resolveReady = resolve;
  });

  win.removeMenu();
  win.setMenuBarVisibility(false);
  win.setSkipTaskbar(true);
  win.setIgnoreMouseEvents(true, { forward: true });

  if (process.platform === 'darwin') {
    win.setAlwaysOnTop(true, 'floating');
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  } else {
    win.setAlwaysOnTop(true);
  }

  win.once('ready-to-show', () => {
    entry.ready = true;
    if (!hidden) win.showInactive();
    win.setIgnoreMouseEvents(true, { forward: true });
    if (entry.resolveReady) entry.resolveReady();
  });

  win.loadFile(RENDERER_PATH).catch((error) => {
    console.error(`[desktop-pets] failed to load renderer: ${error.message}`);
    smokeErrors.push(`renderer load failed: ${error.message}`);
  });

  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());

  win.webContents.on('console-message', (_event, ...args) => {
    const details = args[0] && typeof args[0] === 'object' ? args[0] : null;
    const level = details ? details.level : args[0];
    const message = details ? details.message : args[1];
    const isError = level === 'error' || level === 3;
    if (SMOKE || isError) {
      console.log(`[renderer:${entry.name}] ${message}`);
    }
    if (isError) smokeErrors.push(`${entry.name}: ${message}`);
  });

  win.webContents.on('render-process-gone', (_event, details) => {
    console.error(`[desktop-pets] ${entry.name} renderer exited: ${details.reason}`);
    smokeErrors.push(`${entry.name}: renderer ${details.reason}`);
  });

  win.on('closed', () => {
    entry.ready = false;
    entry.win = null;
    if (entries.get(entry.name) === entry) entries.delete(entry.name);
    if (dragState && dragState.name === entry.name) stopDrag();
    // Do not lose the last few seconds of stats when a window is closed alone.
    try {
      store.savePetState(entry.name, entry.engine.getSaveData(Date.now()));
    } catch (error) {
      console.error(`[desktop-pets] could not save ${entry.name}: ${error.message}`);
    }
    rebuildTrayMenu();
  });
}

// ---------------------------------------------------------------------------
// Per-frame simulation loop + persistence
// ---------------------------------------------------------------------------

function startTimers() {
  if (behaviorTimer) return;

  behaviorTimer = setInterval(() => {
    const now = Date.now();

    // Share every pet's current sprite rectangle so walkers can turn around
    // instead of walking through each other.
    const rects = new Map();
    for (const entry of entries.values()) {
      if (entry.win && !entry.win.isDestroyed()) rects.set(entry.name, entry.engine.getSpriteRect());
    }

    for (const entry of entries.values()) {
      if (!entry.win || entry.win.isDestroyed()) continue;

      const others = [];
      for (const [name, rect] of rects) {
        if (name !== entry.name) others.push(rect);
      }
      entry.engine.setObstacles(others);

      const snapshot = entry.engine.tick(now);

      if (!hidden) {
        const targetX = Math.round(snapshot.x);
        const targetY = Math.round(snapshot.y);
        const last = entry.lastPosition;
        if (!last || last.x !== targetX || last.y !== targetY) {
          entry.win.setPosition(targetX, targetY, false);
          entry.lastPosition = { x: targetX, y: targetY };
        }
      }

      // A sitting pet sends nothing: only a visible change wakes its renderer.
      // This is the difference between one IPC message per pet per 40 ms and a
      // handful per minute while the pack is idling.
      const signature = snapshotSignature(snapshot);
      if (
        !hidden &&
        signature !== entry.lastSentSignature &&
        !entry.win.webContents.isDestroyed()
      ) {
        entry.win.webContents.send('pet:state', snapshot);
        entry.lastSentSignature = signature;
      }
    }
  }, BEHAVIOR_INTERVAL_MS);

  hoverTimer = setInterval(updateHoverState, HOVER_INTERVAL_MS);
  saveTimer = setInterval(saveAllPets, 15000);
  breakTimer = setInterval(checkBreakReminder, BREAK.pollMs);
}

/**
 * Everything the renderer draws. Position, stats and interaction flags are
 * deliberately left out: the window moves itself and the stats card polls its
 * own snapshot, so sending those would only wake the renderer for nothing.
 */
function snapshotSignature(snapshot) {
  return [
    snapshot.state,
    Math.round(snapshot.innerX),
    snapshot.sleeping ? 1 : 0,
    snapshot.dragging ? 1 : 0,
    snapshot.facing,
    snapshot.bubble ? snapshot.bubble.text : '',
    snapshot.food
      ? `food:${Math.round(snapshot.food.x)}:${Math.round(snapshot.food.y)}:${Math.round(
          snapshot.food.scale * 20
        )}`
      : '',
    snapshot.ball
      ? `ball:${Math.round(snapshot.ball.x)}:${Math.round(snapshot.ball.y)}:${
          snapshot.ball.grabbed ? 1 : 0
        }`
      : '',
  ].join('|');
}

/** Re-apply each pet's work area after a display change. */
function refreshBounds() {
  for (const entry of entries.values()) {
    if (!entry.win || entry.win.isDestroyed()) continue;
    const display = screen.getDisplayMatching(entry.win.getBounds());
    entry.engine.setBounds(display.workArea);
    if (!hidden && !dragState) {
      const x = Math.round(entry.engine.x);
      const y = Math.round(entry.engine.y);
      entry.win.setPosition(x, y, false);
      entry.lastPosition = { x, y };
    }
  }
}

function saveAllPets() {
  if (entries.size === 0) return;
  const now = Date.now();
  const payload = {};
  for (const entry of entries.values()) {
    payload[entry.name] = entry.engine.getSaveData(now);
  }
  try {
    store.savePetStates(payload);
  } catch (error) {
    console.error(`[desktop-pets] could not save stats: ${error.message}`);
  }
}

function clearTimers() {
  if (behaviorTimer) clearInterval(behaviorTimer);
  if (hoverTimer) clearInterval(hoverTimer);
  if (saveTimer) clearInterval(saveTimer);
  if (breakTimer) clearInterval(breakTimer);
  behaviorTimer = null;
  hoverTimer = null;
  saveTimer = null;
  breakTimer = null;
}

// ---------------------------------------------------------------------------
// Break reminders
// ---------------------------------------------------------------------------

/**
 * powerMonitor reports how long the keyboard and mouse have been quiet. If the
 * user has been at the screen without a real pause for a long stretch, every
 * pet asks them to take a break; the nudge repeats at a calm interval.
 */
function checkBreakReminder() {
  if (hidden || entries.size === 0) return;

  const now = Date.now();
  const idleSeconds = powerMonitor.getSystemIdleTime();

  if (idleSeconds >= BREAK.idleResetSeconds) {
    continuousActiveSince = null;
    lastBreakReminderAt = 0;
    return;
  }

  if (continuousActiveSince === null) {
    // Start the clock at the last input rather than at this poll.
    continuousActiveSince = now - idleSeconds * 1000;
    return;
  }

  if (now - continuousActiveSince < BREAK.reminderAfterMs) return;
  if (now - lastBreakReminderAt < BREAK.repeatMs) return;

  lastBreakReminderAt = now;
  const message = BREAK_MESSAGES[Math.floor(Math.random() * BREAK_MESSAGES.length)];
  const minutes = Math.round((now - continuousActiveSince) / 60000);
  console.log(`[desktop-pets] break reminder after ${minutes} minute(s) of screen time`);

  for (const entry of entries.values()) {
    if (!entry.win || entry.win.isDestroyed()) continue;
    entry.engine.remind(message, now, BREAK.bubbleMs);
    if (!entry.win.webContents.isDestroyed()) {
      entry.win.webContents.send('pet:state', entry.engine.getSnapshot(now));
    }
  }
}

function shutdown() {
  if (quitting) return;
  quitting = true;
  stopDrag();
  closeStatsWindow();
  clearTimers();
  saveAllPets();
  if (tray && !tray.isDestroyed()) tray.destroy();
}

// ---------------------------------------------------------------------------
// Click-through hit testing
//
// The window is only interactive while the cursor is over an opaque sprite
// pixel or the play ball. Everything else passes through to the desktop.
// ---------------------------------------------------------------------------

function updateHoverState() {
  if (hidden || dragState) return;
  const cursor = screen.getCursorScreenPoint();

  // Skip the alpha-mask scan when neither the cursor nor any pet moved or
  // changed pose: the previous answer must still be right.
  const key = hoverKey(cursor);
  if (key === lastHoverKey) return;
  lastHoverKey = key;

  for (const entry of entries.values()) {
    if (!entry.win || entry.win.isDestroyed() || !entry.ready) continue;

    const over = isCursorOverInteractivePixel(entry, cursor);
    if (over === entry.interactive) continue;

    entry.interactive = over;
    entry.win.setIgnoreMouseEvents(!over, { forward: true });
  }
}

function hoverKey(cursor) {
  const parts = [cursor.x, cursor.y];
  for (const entry of entries.values()) {
    const engine = entry.engine;
    parts.push(
      entry.name,
      engine.state,
      Math.round(engine.x),
      Math.round(engine.y),
      Math.round(engine.innerX)
    );
  }
  return parts.join(':');
}

function isCursorOverInteractivePixel(entry, cursor) {
  const { engine, pet } = entry;
  const winX = engine.x;
  const winY = engine.y;

  const spriteLeft = winX + engine.innerX;
  const spriteTop =
    winY + entry.windowSize.height - pet.bottomPadding - engine.spriteHeight;

  if (
    cursor.x >= spriteLeft &&
    cursor.x <= spriteLeft + engine.spriteWidth &&
    cursor.y >= spriteTop &&
    cursor.y <= spriteTop + engine.spriteHeight
  ) {
    // On Windows, transparent pixels inside the sprite frame still swallow
    // right-clicks because the window is click-through there. Treat the whole
    // frame as interactive on Windows so the context menu can open.
    if (process.platform === 'win32') return true;
    const animation = pet.animations[engine.state] || pet.animations.idle;
    const mask = getAlphaMask(entry, animation);

    // Without a usable mask (unexpected image), fall back to the whole frame.
    if (!mask) return true;

    const age = Math.max(0, Date.now() - engine.stateStartedAt);
    const frame = Math.floor((age / 1000) * animation.fps) % animation.frames;
    let localX = (cursor.x - spriteLeft) / pet.scale;
    const localY = (cursor.y - spriteTop) / pet.scale;
    // The renderer mirrors the eat sheet for a left-facing pet; mirror the
    // probe point the same way so click-through still matches the sprite.
    if (engine.state === 'eat' && engine.facing === -1) {
      localX = pet.frameWidth - localX;
    }
    return mask.alphaAt(frame, localX, localY);
  }

  // The ball is draggable only while it exists.
  if (engine.state === 'play' && engine.ball) {
    const ballX = winX + engine.ball.x;
    const ballY = winY + engine.ball.y;
    const distance = Math.hypot(cursor.x - ballX, cursor.y - ballY);
    if (distance <= engine.ball.radius + 6) return true;
  }

  return false;
}

function getAlphaMask(entry, animation) {
  // Include the frame count in the key: packs are allowed to reuse a sheet
  // between states, but the frame mapping must not leak between animations.
  const cacheKey = `${animation.file}:${animation.frames}`;
  if (entry.masks.has(cacheKey)) return entry.masks.get(cacheKey);

  let mask = null;
  try {
    const image = nativeImage.createFromPath(path.join(entry.pet.directory, animation.file));
    const size = image.getSize();
    const bitmap = image.toBitmap();
    const sheetWidth = entry.pet.frameWidth * animation.frames;

    if (
      size.width === sheetWidth &&
      size.height === entry.pet.frameHeight &&
      bitmap.length === sheetWidth * size.height * 4
    ) {
      mask = {
        alphaAt(frame, frameX, frameY) {
          const x = Math.floor(frameX);
          const y = Math.floor(frameY);
          if (x < 0 || y < 0 || x >= entry.pet.frameWidth || y >= entry.pet.frameHeight) {
            return false;
          }
          const sheetX = Math.min(animation.frames - 1, Math.max(0, frame)) * entry.pet.frameWidth + x;
          const index = (y * sheetWidth + sheetX) * 4 + 3;
          return bitmap[index] > 16;
        },
      };
    }
  } catch (error) {
    console.warn(`[desktop-pets] alpha mask unavailable for ${animation.file}: ${error.message}`);
  }

  entry.masks.set(cacheKey, mask);
  return mask;
}

// ---------------------------------------------------------------------------
// Dragging with the real cursor
// ---------------------------------------------------------------------------

function startDrag(entry) {
  if (dragState || !entry.win || entry.win.isDestroyed()) return;
  const now = Date.now();
  if (!entry.engine.pickUp(now)) return;

  const cursor = screen.getCursorScreenPoint();
  if (SMOKE) console.log(`[smoke] drag start ${entry.name} at ${cursor.x},${cursor.y}`);
  dragState = {
    name: entry.name,
    grabX: cursor.x - entry.engine.x,
    grabY: cursor.y - entry.engine.y,
    startedAt: now,
    timer: setInterval(tickDrag, 16),
  };

  entry.interactive = true;
  entry.win.setIgnoreMouseEvents(false);
}

function tickDrag() {
  if (!dragState) return;
  const entry = entries.get(dragState.name);
  if (!entry || !entry.win || entry.win.isDestroyed()) {
    stopDrag();
    return;
  }

  const cursor = screen.getCursorScreenPoint();
  entry.engine.setPosition(cursor.x - dragState.grabX, cursor.y - dragState.grabY);
  const x = Math.round(entry.engine.x);
  const y = Math.round(entry.engine.y);
  entry.win.setPosition(x, y, false);
  entry.lastPosition = { x, y };

  // If the pet hit a screen edge, re-anchor so it does not jump when the
  // cursor comes back.
  dragState.grabX = cursor.x - entry.engine.x;
  dragState.grabY = cursor.y - entry.engine.y;

  if (Date.now() - dragState.startedAt > 30000) stopDrag();
}

function endDrag(entry) {
  if (!dragState || dragState.name !== entry.name) return;
  if (SMOKE) console.log(`[smoke] drag end ${entry.name} at ${entry.engine.x},${entry.engine.y}`);
  stopDrag();
  if (entry.engine) entry.engine.drop(Date.now());
  if (entry.win && !entry.win.isDestroyed()) {
    entry.interactive = false;
    entry.win.setIgnoreMouseEvents(true, { forward: true });
  }
}

function stopDrag() {
  if (!dragState) return;
  clearInterval(dragState.timer);
  dragState = null;
}

// ---------------------------------------------------------------------------
// App menus, tray and visibility
// ---------------------------------------------------------------------------

function createTray() {
  try {
    let icon = nativeImage.createFromPath(TRAY_ICON_PATH);
    if (icon.isEmpty()) throw new Error(`tray icon missing at ${TRAY_ICON_PATH}`);

    const size = process.platform === 'darwin' ? 18 : 20;
    icon = icon.resize({ width: size, height: size });

    tray = new Tray(icon);
    tray.setToolTip('desktop-pets');
    tray.setContextMenu(buildTrayMenu());

    if (process.platform === 'win32') {
      tray.on('click', () => togglePets());
    }
  } catch (error) {
    console.warn(`[desktop-pets] tray unavailable: ${error.message}`);
    tray = null;
  }
}

function buildTrayMenu() {
  const running = new Set(entries.keys());
  const { pets } = listPets();

  const addItems = pets.map((pet) => ({
    label: running.has(pet.id) ? `${pet.name} (running)` : pet.name,
    enabled: !running.has(pet.id),
    click: () => {
      if (addPets([pet.id]) > 0) showPets();
    },
  }));

  return Menu.buildFromTemplate([
    {
      label: hidden ? 'Show pets' : 'Hide pets',
      click: () => togglePets(),
    },
    {
      label: 'Add pet',
      submenu:
        addItems.length > 0
          ? addItems
          : [{ label: 'No pet packs installed', enabled: false }],
    },
    { type: 'separator' },
    {
      label: 'Quit',
      click: () => app.quit(),
    },
  ]);
}

function rebuildTrayMenu() {
  if (!tray || tray.isDestroyed()) return;
  tray.setContextMenu(buildTrayMenu());
}

function showPets() {
  if (entries.size === 0) return;
  hidden = false;
  lastHoverKey = '';
  for (const entry of entries.values()) {
    if (!entry.win || entry.win.isDestroyed()) continue;
    entry.win.showInactive();
    entry.win.setIgnoreMouseEvents(true, { forward: true });
    entry.interactive = false;
    // Force one fresh snapshot and position after being hidden.
    entry.lastPosition = null;
    entry.lastSentSignature = null;
  }
  rebuildTrayMenu();
}

function hidePets() {
  hidden = true;
  closeStatsWindow();
  for (const entry of entries.values()) {
    if (!entry.win || entry.win.isDestroyed()) continue;
    entry.win.hide();
    entry.interactive = false;
  }
  rebuildTrayMenu();
}

function togglePets() {
  if (hidden) showPets();
  else hidePets();
}

function showPetMenu(entry) {
  if (!entry.win || entry.win.isDestroyed()) return;
  const sleeping = entry.engine.sleeping;

  // Timestamps must be read inside the click handlers: a menu can stay open.
  const menu = Menu.buildFromTemplate([
    {
      label: 'Feed',
      click: () => {
        if (entry.engine.feed(Date.now())) saveAllPets();
      },
    },
    {
      label: 'Sleep',
      enabled: !sleeping,
      click: () => {
        entry.engine.startSleep(Date.now());
      },
    },
    {
      label: 'Wake',
      enabled: sleeping,
      click: () => {
        entry.engine.wake(Date.now());
      },
    },
    {
      label: 'Running',
      click: () => {
        entry.engine.run(Date.now());
      },
    },
    {
      label: 'Playing',
      click: () => {
        if (entry.engine.play(Date.now())) saveAllPets();
      },
    },
    {
      label: 'Jumping',
      click: () => {
        entry.engine.jump(Date.now());
      },
    },
    { type: 'separator' },
    {
      label: 'Stats',
      click: () => showStats(entry),
    },
    { type: 'separator' },
    {
      label: 'Remove pet',
      click: () => confirmRemove(entry),
    },
    { type: 'separator' },
    {
      label: 'Quit',
      click: () => app.quit(),
    },
  ]);

  menu.popup({ window: entry.win });
}

/**
 * Remove a pet from the desktop without losing its progress: the window's
 * closed handler saves its stats, and the tray can add it back later.
 */
function confirmRemove(entry) {
  if (!entry.win || entry.win.isDestroyed()) return;

  const choice = dialog.showMessageBoxSync({
    type: 'question',
    title: `Remove ${entry.pet.name}?`,
    message: `Remove ${entry.pet.name} from your desktop?`,
    detail:
      'Its hunger and happiness are saved, so you can add it back at any time from the tray menu.',
    buttons: ['Remove pet', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  });

  if (choice === 0) removePet(entry);
}

function removePet(entry) {
  if (statsPetName === entry.name) closeStatsWindow();
  if (dragState && dragState.name === entry.name) stopDrag();

  if (entry.win && !entry.win.isDestroyed()) {
    // The closed handler saves stats and clears the map entry.
    entry.win.close();
    return;
  }

  entries.delete(entry.name);
  rebuildTrayMenu();
}

// ---------------------------------------------------------------------------
// Stats card window
// ---------------------------------------------------------------------------

function showStats(entry) {
  if (!entry.win || entry.win.isDestroyed()) return;

  if (statsWindow && !statsWindow.isDestroyed()) {
    if (statsPetName === entry.name) {
      positionStatsWindow();
      statsWindow.showInactive();
      return;
    }
    closeStatsWindow();
  }

  const win = new BrowserWindow({
    ...STATS_SIZE,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    webPreferences: {
      preload: STATS_PRELOAD_PATH,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  statsWindow = win;
  statsPetName = entry.name;

  win.removeMenu();
  win.setMenuBarVisibility(false);
  if (process.platform === 'darwin') {
    win.setAlwaysOnTop(true, 'floating');
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  }

  win.once('ready-to-show', () => {
    if (win.isDestroyed()) return;
    positionStatsWindow();
    win.showInactive();
  });

  win.on('closed', () => {
    if (statsWindow === win) {
      statsWindow = null;
      statsPetName = null;
    }
  });

  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());

  win.loadFile(STATS_RENDERER_PATH).catch((error) => {
    console.error(`[desktop-pets] failed to load stats card: ${error.message}`);
  });
}

/** Keep the card just above its pet, inside the same work area as the pet. */
function positionStatsWindow() {
  if (!statsWindow || statsWindow.isDestroyed()) return;

  const entry = entries.get(statsPetName);
  if (!entry || !entry.win || entry.win.isDestroyed()) {
    closeStatsWindow();
    return;
  }

  const [width, height] = statsWindow.getSize();
  const area = screen.getDisplayMatching(entry.win.getBounds()).workArea;
  const petTop =
    entry.engine.y +
    entry.windowSize.height -
    entry.pet.bottomPadding -
    entry.engine.spriteHeight;

  const x = Math.round(
    Math.min(
      Math.max(entry.engine.x + entry.windowSize.width / 2 - width / 2, area.x + 6),
      area.x + area.width - width - 6
    )
  );
  const y = Math.round(
    Math.min(
      Math.max(petTop - height - 8, area.y + 6),
      area.y + area.height - height - 6
    )
  );

  const [currentX, currentY] = statsWindow.getPosition();
  if (currentX !== x || currentY !== y) statsWindow.setPosition(x, y, false);
}

function closeStatsWindow() {
  const win = statsWindow;
  statsWindow = null;
  statsPetName = null;
  if (win && !win.isDestroyed()) win.close();
}

// ---------------------------------------------------------------------------
// IPC
// ---------------------------------------------------------------------------

function entryForSender(sender) {
  for (const entry of entries.values()) {
    if (entry.win && !entry.win.isDestroyed() && entry.win.webContents.id === sender.id) {
      return entry;
    }
  }
  
  return null;
}

// Every action a pet window may request. Anything else is refused, so a broken
// or compromised renderer cannot reach an unexpected branch.
const PET_ACTIONS = new Set([
  'feed',
  'run',
  'jump',
  'play',
  'toggle-sleep',
  'pet',
  'drag-start',
  'drag-end',
  'ball-grab',
  'ball-release',
  'context-menu',
]);

// Coordinates outside this are not a place on any display.
const MAX_COORDINATE = 100000;

function isCoordinate(value) {
  return Number.isFinite(value) && Math.abs(value) <= MAX_COORDINATE;
}

function setupIpc() {
  ipcMain.handle('pet:init', (event) => {
    const entry = entryForSender(event.sender);
    if (!entry) throw new Error('Unknown pet window');

    const { pet } = entry;
    return {
      pet: {
        id: pet.id,
        name: pet.name,
        frameWidth: pet.frameWidth,
        frameHeight: pet.frameHeight,
        scale: pet.scale,
        bottomPadding: pet.bottomPadding,
        food: pet.food,
        animations: pet.animations,
      },
      windowSize: entry.windowSize,
      assetsUrl: pathToFileURL(`${pet.directory}${path.sep}`).href,
      snapshot: entry.engine.getSnapshot(Date.now()),
    };
  });

  ipcMain.handle('pet:action', (event, payload) => {
    const entry = entryForSender(event.sender);
    if (!entry || !payload || typeof payload !== 'object') return { ok: false };

    const type = payload.type;
    if (typeof type !== 'string' || !PET_ACTIONS.has(type)) {
      return { ok: false, error: 'unknown action' };
    }

    const now = Date.now();
    switch (type) {
      case 'feed': {
        const ok = entry.engine.feed(now);
        if (ok) saveAllPets();
        return { ok };
      }
      case 'run':
        return { ok: entry.engine.run(now) };
      case 'jump':
        return { ok: entry.engine.jump(now) };
      case 'play': {
        const ok = entry.engine.play(now);
        if (ok) saveAllPets();
        return { ok };
      }
      case 'toggle-sleep':
        return { ok: true, ...entry.engine.toggleSleep(now) };
      case 'pet':
        return entry.engine.pet(now);
      case 'drag-start':
        startDrag(entry);
        return { ok: true };
      case 'drag-end':
        endDrag(entry);
        return { ok: true };
      case 'ball-grab':
        return { ok: entry.engine.grabBall(now) };
      case 'ball-release':
        return { ok: entry.engine.releaseBall() };
      case 'context-menu':
        showPetMenu(entry);
        return { ok: true };
      default:
        return { ok: false };
    }
  });

  ipcMain.on('pet:ball-move', (event, payload) => {
    const entry = entryForSender(event.sender);
    if (!entry || !payload || typeof payload !== 'object') return;
    const x = Number(payload.x);
    const y = Number(payload.y);
    if (!isCoordinate(x) || !isCoordinate(y)) return;
    entry.engine.moveBall(x, y);
  });

  ipcMain.handle('pet:stats', (event) => {
    if (!statsWindow || statsWindow.isDestroyed()) return null;
    if (event.sender.id !== statsWindow.webContents.id) return null;

    const entry = entries.get(statsPetName);
    if (!entry || !entry.engine) return null;

    positionStatsWindow();
    return {
      name: entry.pet.name,
      food: entry.pet.food,
      snapshot: entry.engine.getSnapshot(Date.now()),
    };
  });

  ipcMain.on('pet:stats-close', (event) => {
    if (!statsWindow || statsWindow.isDestroyed()) return;
    if (event.sender.id !== statsWindow.webContents.id) return;
    closeStatsWindow();
  });

  ipcMain.on('pet:ball-release', (event) => {
    const entry = entryForSender(event.sender);
    if (!entry) return;
    entry.engine.releaseBall();
  });
}

// ---------------------------------------------------------------------------
// CLI argument parsing (the CLI passes `--pets cat dog`)
// ---------------------------------------------------------------------------

function getRequestedPets(argv) {
  const flagIndex = argv.indexOf('--pets');
  if (flagIndex !== -1) {
    const names = [];
    for (let i = flagIndex + 1; i < argv.length; i += 1) {
      if (argv[i].startsWith('--')) break;
      names.push(argv[i]);
    }
    return [...new Set(names)];
  }

  // Dev convenience: `electron . cat`.
  const startIndex = app.isPackaged ? 1 : 2;
  return [
    ...new Set(argv.slice(startIndex).filter((arg) => arg && !arg.startsWith('-'))),
  ];
}

// ---------------------------------------------------------------------------
// Smoke test for development and CI-like verification. Runs a normal app for
// a few seconds, exercises feed/play, captures each window and exits.
// ---------------------------------------------------------------------------

async function runSmokeTest() {
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  try {
    await Promise.race([
      Promise.all([...entries.values()].map((entry) => entry.readyPromise)),
      delay(10000),
    ]);
    await delay(1200);

    const outputDir =
      process.env.DESKTOP_PETS_SMOKE_OUT || path.join(os.tmpdir(), 'desktop-pets-smoke');
    fs.mkdirSync(outputDir, { recursive: true });

    for (const entry of entries.values()) {
      if (!entry.win) continue;
      const image = await entry.win.webContents.capturePage();
      fs.writeFileSync(path.join(outputDir, `idle-${entry.name}.png`), image.toPNG());
    }

    const first = [...entries.values()][0];
    if (first) {
      showStats(first);
      await delay(1000);
      if (statsWindow && !statsWindow.isDestroyed()) {
        const stats = await statsWindow.webContents.capturePage();
        fs.writeFileSync(path.join(outputDir, 'stats.png'), stats.toPNG());
        closeStatsWindow();
      }

      // Removing is the same path as the context menu item, minus the dialog.
      const second = [...entries.values()][1];
      if (second) {
        const removedName = second.name;
        removePet(second);
        // Closing is asynchronous; give the window a moment to go away.
        for (let i = 0; i < 30 && entries.has(removedName); i += 1) await delay(100);
        if (entries.has(removedName)) {
          smokeErrors.push(`remove pet left ${removedName} running`);
        }
      }

      first.engine.feed(Date.now());
      await delay(350);
      const food = await first.win.webContents.capturePage();
      fs.writeFileSync(path.join(outputDir, 'food.png'), food.toPNG());

      await delay(1800);
      const feeding = await first.win.webContents.capturePage();
      fs.writeFileSync(path.join(outputDir, 'feeding.png'), feeding.toPNG());

      // Second snack from the other side exercises the mirrored eat pose.
      await delay(1600);
      const originalRandom = first.engine.random;
      first.engine.random = () => 0.99;
      first.engine.feed(Date.now());
      first.engine.random = originalRandom;
      await delay(2100);
      const feedingRight = await first.win.webContents.capturePage();
      fs.writeFileSync(path.join(outputDir, 'feeding-right.png'), feedingRight.toPNG());
      await delay(1200);

      first.engine.play(Date.now());
      await delay(1600);
      const playing = await first.win.webContents.capturePage();
      fs.writeFileSync(path.join(outputDir, 'playing.png'), playing.toPNG());

      first.engine.startSleep(Date.now(), { silent: true });
      await delay(1200);
      const sleeping = await first.win.webContents.capturePage();
      fs.writeFileSync(path.join(outputDir, 'sleeping.png'), sleeping.toPNG());

      first.engine.wake(Date.now());
      first.engine.stats.hunger = 5;
      first.engine.enterHungry(Date.now());
      await delay(600);
      const hungry = await first.win.webContents.capturePage();
      fs.writeFileSync(path.join(outputDir, 'hungry.png'), hungry.toPNG());

      first.engine.pet(Date.now());
      await delay(500);
      const happy = await first.win.webContents.capturePage();
      fs.writeFileSync(path.join(outputDir, 'happy.png'), happy.toPNG());
    }

    saveAllPets();

    const report = {
      smokeErrors,
      pets: [...entries.values()].map((entry) => {
        const snapshot = entry.engine.getSnapshot(Date.now());
        return {
          name: entry.name,
          state: entry.engine.state,
          stats: snapshot.stats,
          window: entry.win ? entry.win.getPosition() : null,
          engine: {
            x: Math.round(entry.engine.x),
            y: Math.round(entry.engine.y),
            groundY: Math.round(entry.engine.groundY),
            dragging: entry.engine.dragging,
            falling: entry.engine.falling,
          },
        };
      }),
    };
    fs.writeFileSync(path.join(outputDir, 'state.json'), JSON.stringify(report, null, 2));
    console.log(`[smoke] output: ${outputDir}`);
    console.log(`[smoke] renderer errors: ${smokeErrors.length}`);
    console.log(`[smoke] states: ${JSON.stringify(report.pets)}`);

    await delay(200);
    app.exit(smokeErrors.length > 0 ? 1 : 0);
  } catch (error) {
    console.error('[smoke] failed:', error);
    app.exit(1);
  }
}
