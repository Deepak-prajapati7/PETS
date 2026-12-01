'use strict';

/**
 * Renderer bridge for the Neutralino shell.
 *
 * The Electron build talked to the main process over IPC. Neutralino has no
 * cross-window messaging, so the controller publishes one small JSON document
 * (ipc.json) that every window polls, and windows append their own events to a
 * per-pet inbox file the controller reads. This file implements the exact same
 * `window.desktopPets` API the untouched renderer already expects.
 */

(function () {
  const params = new URLSearchParams(location.search);
  const WID = params.get('wid') || 'pet';
  function dataDirFromArgs(args) {
    for (const arg of Array.isArray(args) ? args : []) {
      const match = /^--desktop-pets-data-dir=(.+)$/.exec(arg);
      if (match) return match[1];
    }
    return '';
  }
  const DATA_DIR =
    dataDirFromArgs(window.NL_ARGS) ||
    (typeof NL_DATAPATH === 'string' && NL_DATAPATH) ||
    `${NL_PATH}/data`;

  const debugLog = async (message) => {
    try {
      await Neutralino.filesystem.appendFile(`${DATA_DIR}/pet-${WID}.log`, `${message}\n`);
    } catch {
      /* ignore */
    }
  };
  window.addEventListener('error', (event) => {
    debugLog(`error: ${event && event.message}`);
  });
  window.addEventListener('unhandledrejection', (event) => {
    const reason = event && event.reason;
    debugLog(`rejection: ${(reason && (reason.stack || reason.message)) || reason}`);
  });
  debugLog(`window opened ${location.search}`);
  const IPC_FILE = `${DATA_DIR}/ipc.json`;
  const INIT_FILE = `${DATA_DIR}/init.json`;
  const INBOX_FILE = `${DATA_DIR}/inbox-${WID}.jsonl`;
  const POLL_MS = 40;
  const SCREEN = { width: 0, height: 0 };

  const state = {
    init: null,
    pet: null,
    windowSize: null,
    snapshot: null,
    seq: -1,
    visible: true,
    closing: false,
    dragging: false,
    menuOpen: false,
    menuShift: 0,
    sleeping: false,
    lastSnapshotKey: '',
  };

  const snapshotListeners = [];
  let clientReady = null;

  // -------------------------------------------------------------------------
  // Low-level helpers
  // -------------------------------------------------------------------------

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  async function readJson(file) {
    try {
      const text = await Neutralino.filesystem.readFile(file);
      if (!text) return null;
      return JSON.parse(text);
    } catch {
      return null;
    }
  }

  async function send(event) {
    try {
      await Neutralino.filesystem.appendFile(INBOX_FILE, `${JSON.stringify(event)}\n`);
    } catch (error) {
      console.warn('[desktop-pets] could not reach the controller:', error && error.message);
    }
  }

  async function waitForInit() {
    for (let attempt = 0; attempt < 150; attempt += 1) {
      const data = await readJson(INIT_FILE);
      const entry = data && data.pets && data.pets[WID];
      if (entry) return entry;
      await sleep(100);
    }
    throw new Error('the desktop-pets controller did not start');
  }

  // -------------------------------------------------------------------------
  // Pet action menu (rendered inside this window, which grows to fit it)
  // -------------------------------------------------------------------------

  const menu = document.getElementById('menu');
  const sleepButton = menu && menu.querySelector('[data-act="sleep"]');

  async function growForMenu() {
    const base = state.windowSize || (await Neutralino.window.getSize());
    const box = menu.getBoundingClientRect();
    const extra = Math.ceil(box.height) + 10;
    const width = Math.max(base.width, 210);
    const height = base.height + extra;
    const pos = await Neutralino.window.getPosition();
    state.menuShift = height - base.height;

    // The pet is anchored to the window's bottom edge, so growing upwards
    // keeps it exactly where it was on screen.
    await Neutralino.window.setSize({ width, height, resizable: false });
    await Neutralino.window.move(pos.x, Math.max(0, pos.y - state.menuShift));
  }

  async function shrinkAfterMenu() {
    if (!state.menuShift) return;
    const base = state.windowSize;
    const pos = await Neutralino.window.getPosition();
    await Neutralino.window.setSize({ width: base.width, height: base.height, resizable: false });
    await Neutralino.window.move(pos.x, pos.y + state.menuShift);
    state.menuShift = 0;
  }

  async function openMenu() {
    if (!menu || state.menuOpen) return;
    state.menuOpen = true;
    if (sleepButton) sleepButton.textContent = state.sleeping ? 'Wake' : 'Sleep';
    menu.hidden = false;
    await growForMenu();
  }

  async function closeMenu() {
    if (!menu || !state.menuOpen) return;
    state.menuOpen = false;
    menu.hidden = true;
    await shrinkAfterMenu();
  }

  async function runMenuItem(action) {
    await closeMenu();
    if (action === 'sleep') {
      await send({ type: 'toggle-sleep' });
      return;
    }
    if (action === 'stats') {
      await send({ type: 'stats' });
      return;
    }
    if (action === 'remove') {
      await send({ type: 'remove' });
      return;
    }
    if (action === 'quit') {
      await send({ type: 'quit' });
      return;
    }
    await send({ type: action });
  }

  Neutralino.events.on('windowClose', () => debugLog('windowClose event'));
  window.addEventListener('beforeunload', () => debugLog('beforeunload'));

  if (menu) {
    menu.addEventListener('click', (event) => {
      const button = event.target.closest('button[data-act]');
      if (button) runMenuItem(button.dataset.act);
    });
    window.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') closeMenu();
    });
    window.addEventListener('blur', () => closeMenu());
    window.addEventListener('pointerdown', (event) => {
      if (state.menuOpen && !event.target.closest('#menu')) closeMenu();
    });
  }

  // -------------------------------------------------------------------------
  // Dragging: the window follows the real cursor because it moves itself.
  // -------------------------------------------------------------------------

  let drag = null;

  window.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || state.menuOpen) return;
    drag = { startX: event.screenX, startY: event.screenY, offset: null };
  });

  window.addEventListener('pointermove', async (event) => {
    if (!drag) return;
    if (!drag.offset) {
      if (Math.hypot(event.screenX - drag.startX, event.screenY - drag.startY) < 5) return;
      const pos = await Neutralino.window.getPosition();
      drag.offset = { x: event.screenX - pos.x, y: event.screenY - pos.y };
      state.dragging = true;
    }

    const width = SCREEN.width || window.screen.availWidth;
    const height = SCREEN.height || window.screen.availHeight;
    const size = state.windowSize || { width: 284, height: 244 };
    const x = Math.round(
      Math.min(Math.max(0, event.screenX - drag.offset.x), Math.max(0, width - size.width))
    );
    const y = Math.round(
      Math.min(Math.max(0, event.screenY - drag.offset.y), Math.max(0, height - size.height))
    );

    await Neutralino.window.move(x, y);
    await send({ type: 'drag-move', x, y });
  });

  const endDrag = () => {
    if (drag && drag.offset) state.dragging = false;
    drag = null;
  };
  window.addEventListener('pointerup', endDrag);
  window.addEventListener('pointercancel', endDrag);
  window.addEventListener('blur', endDrag);

  // -------------------------------------------------------------------------
  // Snapshot polling
  // -------------------------------------------------------------------------

  function applySnapshot(snapshot) {
    if (!snapshot) return;
    state.snapshot = snapshot;
    state.sleeping = Boolean(snapshot.sleeping);
    for (const listener of snapshotListeners) {
      try {
        listener(snapshot);
      } catch (error) {
        console.error('[desktop-pets] snapshot listener failed:', error && error.message);
      }
    }
  }

  let pollTimer = null;

  /**
   * Close this pet's window without touching the rest of the app.
   *
   * `app.exit()` shuts down the whole application, so removing one pet used to
   * take every other pet and the tray with it. Every Neutralino window runs in
   * its own process, so `app.killProcess()` ends exactly this window.
   */
  async function shutdown() {
    if (state.closing) return;
    state.closing = true;
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    try {
      await Neutralino.window.hide();
    } catch {
      /* already gone */
    }
    try {
      await Neutralino.app.killProcess();
    } catch (error) {
      await debugLog(`could not close window: ${error && error.message}`);
    }
  }

  async function applyEntry(entry) {
    if (!entry) return;

    if (entry.closing && !state.closing) {
      await shutdown();
      return;
    }

    if (entry.visible === false && state.visible) {
      state.visible = false;
      await Neutralino.window.hide();
    } else if (entry.visible !== false && !state.visible) {
      state.visible = true;
      await Neutralino.window.show();
    }

    // While the user drags, the cursor owns the window position.
    if (!state.dragging && !state.menuOpen && Number.isFinite(entry.x) && Number.isFinite(entry.y)) {
      await Neutralino.window.move(Math.round(entry.x), Math.round(entry.y));
    }

    if (entry.snapshot && entry.seq !== state.seq) {
      state.seq = entry.seq;
      applySnapshot(entry.snapshot);
    }

    if (entry.snapshotFile) {
      const target = entry.snapshotFile;
      try {
        await Neutralino.window.snapshot(target);
        await send({ type: 'snapshot-done', path: target });
      } catch (error) {
        await send({ type: 'snapshot-failed', path: target, message: String(error && error.message) });
      }
    }

    if (entry.screen) {
      SCREEN.width = entry.screen.width;
      SCREEN.height = entry.screen.height;
    }
  }

  let polled = 0;
  async function poll() {
    const data = await readJson(IPC_FILE);
    if (!data || !data.pets) {
      if (polled < 3) await debugLog('ipc not ready');
      polled += 1;
      return;
    }
    if (polled < 3) {
      await debugLog(`poll ok, pets=${Object.keys(data.pets).join(',')}`);
      polled += 1;
    }
    await applyEntry(data.pets[WID]);
  }

  // -------------------------------------------------------------------------
  // The API the untouched renderer uses
  // -------------------------------------------------------------------------

  let lastActivityAt = 0;

  const ready = (async () => {
    await Neutralino.init();
    await debugLog('client connected');
    state.init = await waitForInit();
    await debugLog(`init data loaded for ${WID}`);
    state.pet = state.init.pet;
    state.windowSize = state.init.windowSize;
    state.snapshot = state.init.snapshot || null;
    state.seq = state.init.seq || 0;
    state.sleeping = Boolean(state.snapshot && state.snapshot.sleeping);
    if (state.init.screen) {
      SCREEN.width = state.init.screen.width;
      SCREEN.height = state.init.screen.height;
    }

    await debugLog(`window size ${state.windowSize.width}x${state.windowSize.height}`);
    await send({ type: 'ready' });
    await debugLog('ready sent');
    let beats = 0;
    pollTimer = setInterval(() => {
      if (state.closing) return;
      poll().catch((error) => debugLog(`poll failed ${error && error.message}`));
      beats += 1;
      if (beats === 5 || beats === 25 || beats === 100) {
        debugLog(`alive beat ${beats} seq=${state.seq} visible=${state.visible}`);
      }
    }, POLL_MS);
    return state.init;
  })();

  window.desktopPets = {
    init: () =>
      ready.then(() => ({
        pet: state.pet,
        windowSize: state.windowSize,
        assetsUrl: state.init.assetsUrl,
        snapshot: state.snapshot || state.init.snapshot,
      })),

    onState: (callback) => {
      if (typeof callback === 'function') snapshotListeners.push(callback);
    },

    action: async (payload) => {
      if (!payload || typeof payload.type !== 'string') return { ok: false };
      if (payload.type === 'context-menu') {
        await debugLog('context-menu requested');
        await openMenu();
        return { ok: true };
      }
      if (payload.type === 'pet') {
        await send({ type: 'pet' });
        return { ok: true, hearts: true };
      }
      await send(payload);
      return { ok: true };
    },

    moveBall: (x, y) => {
      send({ type: 'ball-move', x: Number(x), y: Number(y) }).catch(() => {});
    },

    releaseBall: () => {
      send({ type: 'ball-release' }).catch(() => {});
    },
  };

  // Coarse "the user is here" signal for break reminders: at most one per 10s.
  window.addEventListener('pointermove', () => {
    const now = Date.now();
    if (now - lastActivityAt < 10000) return;
    lastActivityAt = now;
    send({ type: 'activity' }).catch(() => {});
  });
})();
