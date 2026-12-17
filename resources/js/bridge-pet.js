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
  const V = window.DesktopPetsValidation;
  const params = new URLSearchParams(location.search);
  const rawWid = params.get('wid');
  const WID = V && V.isSafeId(rawWid) ? rawWid : null;

  function dataDirFromArgs(args) {
    for (const arg of Array.isArray(args) ? args : []) {
      const uriMatch = /^--desktop-pets-data-dir-uri=(.+)$/.exec(arg);
      if (uriMatch) {
        try {
          const decoded = decodeURIComponent(uriMatch[1]);
          if (!V || V.isSafeDataDir(decoded)) return decoded;
        } catch {
          /* ignore malformed URI */
        }
      }
      const match = /^--desktop-pets-data-dir=(.+)$/.exec(arg);
      if (match && (!V || V.isSafeDataDir(match[1]))) return match[1];
    }
    return '';
  }

  const DATA_DIR =
    dataDirFromArgs(window.NL_ARGS) ||
    (typeof NL_DATAPATH === 'string' && (!V || V.isSafeDataDir(NL_DATAPATH)) && NL_DATAPATH) ||
    `${NL_PATH}/data`;

  let debugEnabled = false;
  const debugLog = async (message) => {
    if (!debugEnabled || !WID) return;
    try {
      await Neutralino.filesystem.appendFile(`${DATA_DIR}/debug.log`, `[pet:${WID}] ${message}\n`);
    } catch {
      /* logging is best effort */
    }
  };
  window.addEventListener('error', (event) => {
    debugLog(`error: ${event && event.message}`);
  });
  window.addEventListener('unhandledrejection', (event) => {
    const reason = event && event.reason;
    debugLog(`rejection: ${(reason && reason.message) || reason}`);
  });
  const IPC_FILE = `${DATA_DIR}/ipc.json`;
  const INIT_FILE = `${DATA_DIR}/init.json`;
  const LOCK_FILE = `${DATA_DIR}/controller.lock`;
  const INBOX_FILE = WID ? `${DATA_DIR}/inbox-${WID}.jsonl` : '';
  const POLL_MS = 25;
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
    sleeping: false,
    lastSnapshotKey: '',
  };

  const snapshotListeners = [];
  let lastWinX = null;
  let lastWinY = null;
  let targetWinX = null;
  let targetWinY = null;
  let smoothWinX = null;
  let smoothWinY = null;
  let winRaf = null;
  let lastAlwaysOnTop = false;
  let winMoving = false;
  let pendingWinPos = null;
  let lastSnapshotFile = null;
  let takingSnapshot = false;
  let pollInFlight = false;

  async function flushWinMove() {
    if (winMoving) return;
    winMoving = true;
    try {
      while (pendingWinPos && !state.dragging && !state.closing) {
        const next = pendingWinPos;
        pendingWinPos = null;
        if (next.x === lastWinX && next.y === lastWinY) continue;
        await Neutralino.window.move(next.x, next.y);
        lastWinX = next.x;
        lastWinY = next.y;
      }
    } finally {
      winMoving = false;
    }
  }

  function stepWindowMotion() {
    winRaf = null;
    if (state.dragging || state.closing || targetWinX === null || targetWinY === null) return;
    if (smoothWinX === null || smoothWinY === null) {
      smoothWinX = targetWinX;
      smoothWinY = targetWinY;
    } else {
      const dx = targetWinX - smoothWinX;
      const dy = targetWinY - smoothWinY;
      const dist = Math.hypot(dx, dy);
      if (dist <= 0.35 || dist > 64) {
        smoothWinX = targetWinX;
        smoothWinY = targetWinY;
      } else {
        smoothWinX += dx * 0.42;
        smoothWinY += dy * 0.42;
      }
    }

    const nextX = Math.round(smoothWinX);
    const nextY = Math.round(smoothWinY);
    if (nextX !== lastWinX || nextY !== lastWinY) {
      pendingWinPos = { x: nextX, y: nextY };
      flushWinMove().catch(() => {});
    }

    if (
      Math.abs(targetWinX - smoothWinX) > 0.35 ||
      Math.abs(targetWinY - smoothWinY) > 0.35
    ) {
      if (typeof requestAnimationFrame === 'function') {
        winRaf = requestAnimationFrame(stepWindowMotion);
      }
    }
  }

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
    if (!INBOX_FILE) return;
    try {
      await Neutralino.filesystem.appendFile(INBOX_FILE, `${JSON.stringify(event)}\n`);
    } catch (error) {
      console.warn('[desktop-pets] could not reach the controller:', error && error.message);
    }
  }

  async function waitForInit() {
    if (!WID) throw new Error('invalid pet window identifier');
    for (let attempt = 0; attempt < 150; attempt += 1) {
      const data = await readJson(INIT_FILE);
      const entry =
        data && data.pets && Object.hasOwn(data.pets, WID) ? data.pets[WID] : null;
      if (entry) return entry;
      await sleep(100);
    }
    throw new Error('the desktop-pets controller did not start');
  }

  // -------------------------------------------------------------------------
  // In-window pet action menu (compact overlay: never resizes or opens another
  // window, and never moves the pet upward)
  // -------------------------------------------------------------------------

  const menu = document.getElementById('menu');
  const sleepButton = menu && menu.querySelector('[data-act="sleep"]');

  function openMenu() {
    if (!menu || state.menuOpen) return;
    state.menuOpen = true;
    if (sleepButton) sleepButton.textContent = state.sleeping ? 'Wake' : 'Sleep';
    menu.hidden = false;
  }

  function closeMenu() {
    if (!menu || !state.menuOpen) return;
    state.menuOpen = false;
    menu.hidden = true;
  }

  async function runMenuItem(action) {
    closeMenu();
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
    if (V && V.safeAction({ type: action })) {
      await send({ type: action });
    }
  }

  Neutralino.events.on('windowClose', () => {
    debugLog('windowClose event');
    shutdown();
  });
  window.addEventListener('beforeunload', () => debugLog('beforeunload'));

  if (menu) {
    menu.addEventListener('pointerdown', (event) => {
      event.stopPropagation();
    });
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
  let dragMoving = false;
  let pendingDragPos = null;

  async function flushDragMove() {
    if (dragMoving) return;
    dragMoving = true;
    try {
      while (pendingDragPos && drag && !state.closing) {
        const next = pendingDragPos;
        pendingDragPos = null;
        await Neutralino.window.move(next.x, next.y);
        lastWinX = next.x;
        lastWinY = next.y;
        await send({ type: 'drag-move', x: next.x, y: next.y });
      }
    } finally {
      dragMoving = false;
    }
  }

  window.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || state.menuOpen) return;
    drag = {
      startX: event.screenX,
      startY: event.screenY,
      offset: null,
      initializing: false,
    };
  });

  window.addEventListener('pointermove', async (event) => {
    if (!drag || state.closing) return;
    if (!drag.offset) {
      if (drag.initializing) return;
      if (Math.hypot(event.screenX - drag.startX, event.screenY - drag.startY) < 5) return;
      drag.initializing = true;
      try {
        const pos = await Neutralino.window.getPosition();
        if (!drag) return;
        drag.offset = { x: event.screenX - pos.x, y: event.screenY - pos.y };
        state.dragging = true;
      } finally {
        if (drag) drag.initializing = false;
      }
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

    if (V && (!V.isCoordinate(x) || !V.isCoordinate(y))) return;
    pendingDragPos = { x, y };
    flushDragMove().catch(() => {});
  });

  const endDrag = () => {
    if (drag && drag.offset) state.dragging = false;
    drag = null;
    pendingDragPos = null;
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
    if (
      !state.dragging &&
      typeof entry.x === 'number' &&
      typeof entry.y === 'number' &&
      Number.isFinite(entry.x) &&
      Number.isFinite(entry.y)
    ) {
      targetWinX =
        entry.snapshot && typeof entry.snapshot.x === 'number' && Number.isFinite(entry.snapshot.x)
          ? entry.snapshot.x
          : entry.x;
      targetWinY =
        entry.snapshot && typeof entry.snapshot.y === 'number' && Number.isFinite(entry.snapshot.y)
          ? entry.snapshot.y
          : entry.y;
      if (winRaf === null && typeof requestAnimationFrame === 'function') {
        winRaf = requestAnimationFrame(stepWindowMotion);
      } else if (typeof requestAnimationFrame !== 'function') {
        const targetX = Math.round(targetWinX);
        const targetY = Math.round(targetWinY);
        if (targetX !== lastWinX || targetY !== lastWinY) {
          pendingWinPos = { x: targetX, y: targetY };
          flushWinMove().catch(() => {});
        }
      }
    } else if (state.dragging) {
      smoothWinX = null;
      smoothWinY = null;
    }

    if (entry.snapshot && entry.seq !== state.seq) {
      state.seq = entry.seq;
      applySnapshot(entry.snapshot);
    }

    if (
      entry.snapshotFile &&
      entry.snapshotFile !== lastSnapshotFile &&
      !takingSnapshot &&
      (!V || V.isSafeSnapshotPath(entry.snapshotFile))
    ) {
      const target = entry.snapshotFile;
      lastSnapshotFile = target;
      takingSnapshot = true;
      try {
        await Neutralino.window.snapshot(target);
        await send({ type: 'snapshot-done', path: target });
      } catch (error) {
        await send({
          type: 'snapshot-failed',
          path: target,
          message: String(error && error.message),
        });
      } finally {
        takingSnapshot = false;
      }
    } else if (!entry.snapshotFile) {
      lastSnapshotFile = null;
    }

    if (
      entry.screen &&
      typeof entry.screen.width === 'number' &&
      entry.screen.width > 0 &&
      typeof entry.screen.height === 'number' &&
      entry.screen.height > 0
    ) {
      SCREEN.width = entry.screen.width;
      SCREEN.height = entry.screen.height;
    }
  }

  let polled = 0;
  let lastBeat = -1;
  let staleBeatPolls = 0;
  async function poll() {
    if (pollInFlight || state.closing || !WID) return;
    pollInFlight = true;
    try {
      const data = await readJson(IPC_FILE);
      if (data && data.quitting === true) {
        await shutdown();
        return;
      }
      if (!data || !data.pets) {
        if (polled < 3) await debugLog('ipc not ready');
        polled += 1;
        return;
      }
      if (typeof data.beat === 'number') {
        if (data.beat !== lastBeat) {
          lastBeat = data.beat;
          staleBeatPolls = 0;
        } else {
          staleBeatPolls += 1;
          if (staleBeatPolls >= 75 && staleBeatPolls % 25 === 0) {
            const lock = await readJson(LOCK_FILE);
            if (!lock) {
              await debugLog('controller lock gone with stale beat; closing');
              await shutdown();
              return;
            }
          }
        }
      }
      if (polled < 3) {
        await debugLog(`poll ok, pets=${Object.keys(data.pets).join(',')}`);
        polled += 1;
      }
      if (typeof data.alwaysOnTop === 'boolean' && data.alwaysOnTop !== lastAlwaysOnTop) {
        lastAlwaysOnTop = data.alwaysOnTop;
        Neutralino.window.setAlwaysOnTop(data.alwaysOnTop).catch(() => {});
      }
      const entry = Object.hasOwn(data.pets, WID) ? data.pets[WID] : null;
      await applyEntry(entry);
    } finally {
      pollInFlight = false;
    }
  }

  // -------------------------------------------------------------------------
  // The API the untouched renderer uses
  // -------------------------------------------------------------------------

  let lastActivityAt = 0;

  const ready = (async () => {
    await Neutralino.init();
    debugEnabled = (await Neutralino.os.getEnv('DESKTOP_PETS_DEBUG')) === '1';
    if (!WID) {
      await shutdown();
      throw new Error('invalid pet window identifier');
    }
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
    try {
      const visible = await Neutralino.window.isVisible();
      await debugLog(`isVisible=${visible}`);
      if (!visible) {
        await Neutralino.window.show();
        await debugLog('called show()');
      }
    } catch (error) {
      await debugLog(`visibility check failed: ${error && error.message}`);
    }
    await send({ type: 'ready' });
    await debugLog('ready sent');
    let beats = 0;
    pollTimer = setInterval(() => {
      if (state.closing || pollInFlight) return;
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
      const safe = V ? V.safeAction(payload) : payload;
      if (!safe || typeof safe.type !== 'string') return { ok: false, error: 'invalid action' };
      if (safe.type === 'context-menu') {
        await debugLog('context-menu requested');
        openMenu();
        return { ok: true };
      }
      if (safe.type === 'pet') {
        await send({ type: 'pet' });
        return { ok: true, hearts: true };
      }
      await send(safe);
      return { ok: true };
    },

    moveBall: (x, y) => {
      const px = Number(x);
      const py = Number(y);
      if (V && (!V.isCoordinate(px) || !V.isCoordinate(py))) return;
      send({ type: 'ball-move', x: px, y: py }).catch(() => {});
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
