'use strict';

/**
 * Stats card bridge: the card polls the controller's ipc.json for its pet's
 * snapshot, so it stays live without any window-to-window messaging.
 */

(function () {
  const params = new URLSearchParams(location.search);
  const WID = params.get('wid') || 'pet';
  const DATA_DIR =
    (typeof NL_DATAPATH === 'string' && NL_DATAPATH) || `${NL_PATH}/data`;
  const IPC_FILE = `${DATA_DIR}/ipc.json`;

  let missingPolls = 0;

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
      if (!entry) {
        missingPolls += 1;
        // The pet was removed while the card was open.
        if (missingPolls > 4) await Neutralino.app.exit(0);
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
      await Neutralino.app.exit(0);
    },
  };

  Neutralino.init();
})();
