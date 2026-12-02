'use strict';

/**
 * Stats card bridge: the card polls the controller's ipc.json for its pet's
 * snapshot, so it stays live without any window-to-window messaging.
 *
 * It also closes itself with `app.killProcess()`: `app.exit()` would shut down
 * the whole application, which meant closing the card (or removing the pet it
 * belongs to) quit every pet.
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
  const IPC_FILE = `${DATA_DIR}/ipc.json`;
  const LOCK_FILE = `${DATA_DIR}/controller.lock`;
  const INBOX_FILE = WID ? `${DATA_DIR}/inbox-${WID}.jsonl` : '';

  let missingPolls = 0;
  let lastBeat = -1;
  let staleBeatPolls = 0;
  let closing = false;

  async function send(event) {
    if (!INBOX_FILE) return;
    try {
      await Neutralino.filesystem.appendFile(INBOX_FILE, `${JSON.stringify(event)}\n`);
    } catch {
      /* the controller is gone */
    }
  }

  async function closeWindow() {
    if (closing) return;
    closing = true;
    try {
      await Neutralino.window.hide();
    } catch {
      /* already gone */
    }
    try {
      await Neutralino.app.killProcess();
    } catch {
      /* nothing else to do */
    }
  }

  async function readEntry() {
    if (!WID) return null;
    try {
      const text = await Neutralino.filesystem.readFile(IPC_FILE);
      const data = JSON.parse(text);
      if (data && data.quitting === true) return { closing: true };
      if (data && typeof data.beat === 'number') {
        if (data.beat !== lastBeat) {
          lastBeat = data.beat;
          staleBeatPolls = 0;
        } else {
          staleBeatPolls += 1;
          if (staleBeatPolls >= 5) {
            try {
              await Neutralino.filesystem.readFile(LOCK_FILE);
            } catch {
              return { closing: true };
            }
          }
        }
      }
      return data && data.pets && Object.hasOwn(data.pets, WID) ? data.pets[WID] : null;
    } catch {
      return null;
    }
  }

  window.desktopPetsStats = {
    get: async () => {
      if (!WID) {
        await closeWindow();
        throw new Error('Invalid pet identifier.');
      }
      const entry = await readEntry();
      if (entry && entry.closing) {
        await closeWindow();
        throw new Error('This pet is no longer running.');
      }
      if (!entry) {
        missingPolls += 1;
        // The pet was removed while the card was open.
        if (missingPolls > 3) await closeWindow();
        throw new Error('This pet is no longer running.');
      }
      missingPolls = 0;
      return {
        name: entry.name,
        food: entry.food,
        snapshot: entry.snapshot,
      };
    },

    close: async () => {
      await send({ type: 'stats-closed' });
      await closeWindow();
    },
  };

  Neutralino.events.on('windowClose', () => {
    send({ type: 'stats-closed' }).finally(() => closeWindow());
  });

  window.addEventListener('beforeunload', () => {
    send({ type: 'stats-closed' }).catch(() => {});
  });

  Neutralino.init();
})();
