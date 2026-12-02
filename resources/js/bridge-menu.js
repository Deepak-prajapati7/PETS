'use strict';

/**
 * Context menu window: renders actions in an independent borderless popup so
 * the pet window never has to call setSize() (which on macOS strips borderless
 * styling and recenters the pet window). Note: the URL avoids `&` query params
 * because Neutralino's window.create splits/truncates shell args on `&`.
 */
(() => {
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
  const IPC_FILE = `${DATA_DIR}/ipc.json`;
  const INBOX_FILE = WID ? `${DATA_DIR}/inbox-${WID}.jsonl` : null;

  const MENU_ACTIONS = new Set(['feed', 'toggle-sleep', 'run', 'play', 'jump', 'stats', 'remove', 'quit']);
  const STALE_CONTROLLER_MS = 4500;

  let closing = false;
  let pollTimer = null;
  let pollInFlight = false;
  let menuSeq = null;
  let lastBeat = null;
  let lastBeatAt = Date.now();
  let closeOnBlur = false;

  const menu = document.getElementById('menu');
  const sleepButton = menu && menu.querySelector('[data-act="sleep"]');

  async function send(event) {
    if (!INBOX_FILE) return;
    try {
      await Neutralino.filesystem.appendFile(INBOX_FILE, `${JSON.stringify(event)}\n`);
    } catch {
      /* controller may already be exiting */
    }
  }

  async function closeSelf(notify = true) {
    if (closing) return;
    closing = true;
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    if (notify && Number.isInteger(menuSeq) && menuSeq > 0) {
      await send({ type: 'menu-closed', seq: menuSeq });
    }
    try {
      await Neutralino.window.hide();
    } catch {
      /* already hidden */
    }
    try {
      await Neutralino.app.killProcess();
    } catch {
      /* exiting */
    }
  }

  async function runAction(rawAction) {
    const action = rawAction === 'sleep' ? 'toggle-sleep' : rawAction;
    if (!MENU_ACTIONS.has(action)) return;
    await send({ type: action });
    await closeSelf(action !== 'remove' && action !== 'quit');
  }

  async function poll() {
    if (closing || pollInFlight) return;
    pollInFlight = true;
    try {
      const text = await Neutralino.filesystem.readFile(IPC_FILE);
      const data = JSON.parse(text);
      if (data && typeof data.beat === 'number' && data.beat !== lastBeat) {
        lastBeat = data.beat;
        lastBeatAt = Date.now();
      }
      if (!data || data.quitting) {
        await closeSelf(false);
        return;
      }
      const entry = data.pets && WID && Object.hasOwn(data.pets, WID) ? data.pets[WID] : null;
      if (!entry || entry.closing) {
        await closeSelf(false);
        return;
      }
      if (menuSeq === null) {
        if (data.menu && data.menu.name === WID && Number.isInteger(data.menu.seq)) {
          menuSeq = data.menu.seq;
        } else {
          await closeSelf(false);
          return;
        }
      } else if (!data.menu || data.menu.name !== WID || data.menu.seq !== menuSeq) {
        await closeSelf(false);
        return;
      }
      if (sleepButton) {
        const sleeping = entry.snapshot ? entry.snapshot.sleeping : Boolean(data.menu.sleeping);
        sleepButton.textContent = sleeping ? 'Wake' : 'Sleep';
      }
    } catch {
      if (Date.now() - lastBeatAt > STALE_CONTROLLER_MS) {
        await closeSelf(false);
      }
    } finally {
      pollInFlight = false;
    }
  }

  if (menu) {
    menu.addEventListener('click', (event) => {
      const button = event.target.closest('button[data-act]');
      if (button) runAction(button.dataset.act).catch(() => closeSelf(false));
    });
  }

  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeSelf(true);
  });
  window.addEventListener('blur', () => {
    if (closeOnBlur) closeSelf(true);
  });

  Neutralino.init();
  Neutralino.events.on('windowClose', () => closeSelf(true));

  if (!WID) {
    closeSelf(false);
    return;
  }

  Neutralino.window.focus().catch(() => {});
  // Give macOS a brief beat to finish focusing the new borderless window
  // before treating blur as an outside click.
  setTimeout(() => {
    closeOnBlur = true;
  }, 220);

  pollTimer = setInterval(poll, 150);
  poll().catch(() => {});
})();
