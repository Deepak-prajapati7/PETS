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
  const IPC_FILE = `${DATA_DIR}/ipc.json`;
  const INBOX_FILE = `${DATA_DIR}/inbox-${WID}.jsonl`;

  let missingPolls = 0;
  let closing = false;

  async function send(event) {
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
    try {
      const text = await Neutralino.filesystem.readFile(IPC_FILE);
      const data = JSON.parse(text);
      return (data && data.pets && data.pets[WID]) || null;
    } catch {
      return null;
    }
  }

  window.desktopPetsStats = {
    get: async () => {
      const entry = await readEntry();
      if (!entry || entry.closing) {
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

  window.addEventListener('beforeunload', () => {
    send({ type: 'stats-closed' }).catch(() => {});
  });

  Neutralino.init();
})();
