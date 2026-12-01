'use strict';

/**
 * desktop-pets controller (Neutralino shell).
 *
 * This is the port of the old Electron main process. The engine, persistence
 * and tray work exactly as before; what changed is window communication.
 * Neutralino gives every window its own process with no messaging between
 * them, so the controller publishes one JSON document (ipc.json) that each pet
 * window polls for its position and sprite state, and each pet window appends
 * the events it wants handled to a small inbox file.
 */

(async function () {
  // `desktop-pets --data-dir <folder>` (and DESKTOP_PETS_DATA_DIR, which the
  // CLI turns into this argument) overrides Neutralino's default data folder.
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
  const INIT_FILE = `${DATA_DIR}/init.json`;
  const STATE_FILE = `${DATA_DIR}/state.json`;
  const RUNNING_FILE = `${DATA_DIR}/running.json`;
  const APP_PATH = NL_PATH;
  const PETS_DIR = `${APP_PATH}/pets`;

  const BEHAVIOR_INTERVAL_MS = 40;
  const INBOX_INTERVAL_MS = 60;
  const SAVE_INTERVAL_MS = 15000;
  const BREAK = {
    reminderAfterMs: 50 * 60 * 1000,
    idleResetMs: 5 * 60 * 1000,
    repeatMs: 30 * 60 * 1000,
    pollMs: 20000,
    bubbleMs: 9000,
  };
  const BREAK_MESSAGES = [
    'Time for a break!',
    'Stretch your legs!',
    'Look away from the screen for a minute.',
  ];
  const STATS_SIZE = { width: 288, height: 152 };
  const SAFE_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
  // Neutralino's macOS tray implementation segfaults the process when
  // os.setTray() is called a second time, so on Darwin the menu is built once
  // and left alone; elsewhere it is rebuilt whenever the running set changes.
  const TRAY_CAN_REBUILD = (typeof NL_OS === 'string' ? NL_OS : '') !== 'Darwin';
  let traySetOnce = false;

  await Neutralino.init();

  const DEBUG = (await Neutralino.os.getEnv('DESKTOP_PETS_DEBUG')) === '1';
  const dbg = async (...args) => {
    if (!DEBUG) return;
    try {
      await Neutralino.filesystem.appendFile(`${DATA_DIR}/debug.log`, `${args.join(' ')}\n`);
    } catch {
      /* logging is best effort */
    }
  };
  await dbg('init ok, data dir', DATA_DIR, 'app path', APP_PATH);
  if (DEBUG) setInterval(() => dbg(`hb ${new Date().toISOString()}`), 1000);

  const { PetEngine, createStats, applyOfflineDecay, clamp, round1 } =
    await PetsModules.loadModule('/src/pet-engine.js');
  await dbg('engine loaded');
  const loader = await PetsModules.loadModule('/src/pet-loader.js');
  await dbg('loader loaded');

  const entries = new Map();
  const statsWindows = new Map();
  // Pets that were removed but whose window may not have noticed yet. The
  // tombstone keeps publishing `closing` long enough for the 40 ms poll in the
  // pet window to see it; without it the flag lived for a few milliseconds and
  // the window stayed on the desktop.
  const closingPets = new Map();
  const CLOSING_TTL_MS = 15000;
  const smokeErrors = [];
  let trayReady = false;
  let hidden = false;
  let quitting = false;
  let beat = 0;
  let lastActivityAt = Date.now();
  let continuousSince = null;
  let lastReminderAt = 0;
  let lastIpcJson = '';

  const screenArea = {
    x: 0,
    y: 0,
    width: Math.round(window.screen.availWidth || 1440),
    height: Math.round(window.screen.availHeight || 900),
  };

  const log = (...args) => console.log('[desktop-pets]', ...args);

  // -------------------------------------------------------------------------
  // Filesystem helpers
  // -------------------------------------------------------------------------

  async function ensureDataDir() {
    try {
      await Neutralino.filesystem.createDirectory(DATA_DIR);
    } catch {
      /* already there */
    }
  }

  async function readJsonFile(file) {
    try {
      const text = await Neutralino.filesystem.readFile(file);
      return text ? JSON.parse(text) : null;
    } catch {
      return null;
    }
  }

  async function writeJsonFile(file, value) {
    try {
      await Neutralino.filesystem.writeFile(file, JSON.stringify(value));
    } catch (error) {
      console.warn(`[desktop-pets] could not write ${file}: ${error && error.message}`);
    }
  }

  async function listPetIds() {
    let listing;
    try {
      listing = await Neutralino.filesystem.readDirectory(PETS_DIR);
    } catch {
      return [];
    }
    return listing
      .filter((item) => (item.type === undefined || item.type === 'DIRECTORY'))
      .map((item) => item.entry || String(item.path || '').split('/').pop())
      .filter((name) => SAFE_ID.test(name))
      .sort((a, b) => a.localeCompare(b));
  }

  async function loadPetPack(id) {
    let raw;
    try {
      raw = JSON.parse(await Neutralino.filesystem.readFile(`${PETS_DIR}/${id}/pet.json`));
    } catch (error) {
      throw new Error(`could not read pets/${id}/pet.json: ${error && error.message}`);
    }
    const pet = loader.validatePet(raw, { id });
    pet.directory = `${PETS_DIR}/${id}`;
    return pet;
  }

  // -------------------------------------------------------------------------
  // Persistence (same schema the CLI and the Electron build used)
  // -------------------------------------------------------------------------

  function normalizeEntry(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const stats = createStats(raw);
    const updatedAt = Number(raw.updatedAt);
    return {
      hunger: round1(clamp(stats.hunger, 0, 100)),
      happiness: round1(clamp(stats.happiness, 0, 100)),
      updatedAt: Number.isFinite(updatedAt) ? updatedAt : Date.now(),
    };
  }

  async function readState() {
    const raw = await readJsonFile(STATE_FILE);
    const pets = {};
    if (raw && raw.pets && typeof raw.pets === 'object') {
      for (const [name, entry] of Object.entries(raw.pets)) {
        const normalized = normalizeEntry(entry);
        if (normalized) pets[name] = normalized;
      }
    }
    return { version: 1, pets };
  }

  async function saveAllPets() {
    if (entries.size === 0) return;
    const state = await readState();
    const now = Date.now();
    for (const entry of entries.values()) {
      state.pets[entry.name] = entry.engine.getSaveData(now);
    }
    await writeJsonFile(STATE_FILE, state);
  }

  async function rememberRunning() {
    await writeJsonFile(RUNNING_FILE, { pets: [...entries.keys()] });
  }

  // -------------------------------------------------------------------------
  // Pet lifecycle
  // -------------------------------------------------------------------------

  function ipcEntry(entry) {
    return {
      seq: entry.seq,
      x: Math.round(entry.engine.x),
      y: Math.round(entry.engine.y),
      snapshot: entry.snapshot,
      name: entry.pet.name,
      food: entry.pet.food,
      visible: !hidden,
      closing: entry.closing,
      screen: screenArea,
      snapshotFile: entry.snapshotFile,
    };
  }

  async function publishInit() {
    const pets = {};
    for (const entry of entries.values()) {
      pets[entry.name] = {
        pet: {
          id: entry.pet.id,
          name: entry.pet.name,
          frameWidth: entry.pet.frameWidth,
          frameHeight: entry.pet.frameHeight,
          scale: entry.pet.scale,
          bottomPadding: entry.pet.bottomPadding,
          food: entry.pet.food,
          animations: entry.pet.animations,
        },
        windowSize: entry.windowSize,
        assetsUrl: `/pets/${entry.pet.id}/`,
        snapshot: entry.snapshot,
        seq: entry.seq,
        screen: screenArea,
      };
    }
    await writeJsonFile(INIT_FILE, { pets });
  }

  async function publishIpc(force = false) {
    const pets = {};
    for (const entry of entries.values()) pets[entry.name] = ipcEntry(entry);
    const now = Date.now();
    for (const [name, expiresAt] of closingPets) {
      if (expiresAt <= now) {
        closingPets.delete(name);
        continue;
      }
      pets[name] = { closing: true, visible: false, seq: -1, name };
    }
    const document = { pets, beat };
    const text = JSON.stringify(document);
    if (!force && text === lastIpcJson) return;
    lastIpcJson = text;
    try {
      await Neutralino.filesystem.writeFile(IPC_FILE, text);
    } catch (error) {
      console.warn('[desktop-pets] ipc write failed:', error && error.message);
    }
  }

  async function addPets(names) {
    let added = 0;
    const state = await readState();

    for (const rawName of names) {
      const name = String(rawName || '').trim();
      if (!name || entries.has(name)) continue;
      closingPets.delete(name);

      let pet;
      try {
        pet = await loadPetPack(name);
      } catch (error) {
        console.error(`[desktop-pets] ${error && error.message}`);
        continue;
      }

      const windowSize = loader.getWindowSize(pet);
      const saved = state.pets[name];
      let stats = createStats();
      if (saved) stats = applyOfflineDecay(saved, Math.max(0, Date.now() - saved.updatedAt));

      const engine = new PetEngine({ pet, stats, windowSize, bounds: screenArea });
      engine.x = findSpawnX(engine.x, windowSize);

      const entry = {
        name,
        pet,
        engine,
        windowSize,
        seq: 0,
        snapshot: engine.getSnapshot(Date.now()),
        snapshotFile: null,
        closing: false,
        ready: false,
      };
      entries.set(name, entry);
      added += 1;

      await publishInit();
      await dbg('created init.json for', name);
      await createPetWindow(entry);
      await dbg('returned from createWindow for', name);
    }

    if (added > 0) {
      await dbg('remembering running pets');
      await rememberRunning();
      await dbg('publishing ipc');
      await publishIpc(true);
      await dbg('rebuilding tray');
      await rebuildTray();
      await dbg('addPets finished');
    }
    return added;
  }

  function findSpawnX(defaultX, windowSize) {
    const occupied = [...entries.values()].map((entry) => entry.engine.x);
    const maxX = screenArea.x + screenArea.width - windowSize.width;
    const step = windowSize.width + 16;
    const clear = (x) => occupied.every((other) => Math.abs(other - x) >= step);

    if (occupied.length === 0) return Math.round(Math.min(maxX, Math.max(screenArea.x, defaultX)));
    for (let ring = 1; ring <= 12; ring += 1) {
      for (const candidate of [defaultX + ring * step, defaultX - ring * step]) {
        if (candidate < screenArea.x || candidate > maxX) continue;
        if (clear(candidate)) return Math.round(candidate);
      }
    }
    return Math.round(Math.min(maxX, Math.max(screenArea.x, defaultX)));
  }

  async function createPetWindow(entry) {
    const { width, height } = entry.windowSize;
    try {
      await Neutralino.window.create(`/resources/pet.html?wid=${encodeURIComponent(entry.name)}`, {
        width,
        height,
        x: Math.round(entry.engine.x),
        y: Math.round(entry.engine.y),
        borderless: true,
        alwaysOnTop: true,
        maximizable: false,
        minimizable: false,
        exitProcessOnClose: false,
        // Hidden windows inherit the controller's hidden mode and have their
        // timers suspended, so pet windows must ask to be shown.
        hidden: false,
        // Keep the app on the same data folder the controller uses.
        processArgs: `--desktop-pets-data-dir=${DATA_DIR}`,
      });
      log(`${entry.pet.name} window created`);
      await dbg('window created for', entry.name);
    } catch (error) {
      smokeErrors.push(`window create failed: ${error && error.message}`);
      console.error('[desktop-pets] could not create window:', error && error.message);
      await dbg('window create failed', String(error && error.message));
    }
  }

  async function requestSnapshot(entry, path) {
    entry.snapshotFile = path;
    await publishIpc(true);
    entry.snapshotFile = null;
  }

  async function removePet(name) {
    const entry = entries.get(name);
    if (!entry) return;

    // A hidden window has its timers suspended, so it would never see the
    // request. Show the pets for a moment so the window can act on it.
    if (hidden) await togglePets();

    closingPets.set(name, Date.now() + CLOSING_TTL_MS);
    entry.closing = true;
    await publishIpc(true);

    entries.delete(name);
    statsWindows.delete(name);
    await saveAllPets();
    await rememberRunning();
    await rebuildTray();
    await publishIpc(true);
    log(`removed ${name}`);
  }

  // -------------------------------------------------------------------------
  // Simulation loop
  // -------------------------------------------------------------------------

  setInterval(async () => {
    if (entries.size === 0) return;
    const now = Date.now();
    beat += 1;

    const rects = new Map();
    for (const entry of entries.values()) rects.set(entry.name, entry.engine.getSpriteRect());

    for (const entry of entries.values()) {
      const obstacles = [];
      for (const [name, rect] of rects) if (name !== entry.name) obstacles.push(rect);
      entry.engine.setObstacles(obstacles);

      const snapshot = entry.engine.tick(now);
      entry.snapshot = snapshot;
      entry.seq += 1;
    }

    await publishIpc();
  }, BEHAVIOR_INTERVAL_MS);

  // -------------------------------------------------------------------------
  // Inbox: everything a pet window wants done
  // -------------------------------------------------------------------------

  async function flushInbox(name) {
    const file = `${DATA_DIR}/inbox-${name}.jsonl`;
    let text;
    try {
      text = await Neutralino.filesystem.readFile(file);
    } catch {
      return;
    }
    if (!text || !text.trim()) return;

    try {
      await Neutralino.filesystem.writeFile(file, '');
    } catch {
      /* the next pass will read it again */
    }

    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        continue;
      }
      await handleEvent(name, event);
    }
  }

  async function handleEvent(name, event) {
    const entry = entries.get(name);
    if (!entry || !event || typeof event.type !== 'string') return;
    const now = Date.now();

    switch (event.type) {
      case 'ready':
        entry.ready = true;
        break;
      case 'activity':
        lastActivityAt = now;
        if (continuousSince === null) continuousSince = now;
        break;
      case 'feed':
        if (entry.engine.feed(now)) await saveAllPets();
        break;
      case 'run':
        entry.engine.run(now);
        break;
      case 'jump':
        entry.engine.jump(now);
        break;
      case 'play':
        if (entry.engine.play(now)) await saveAllPets();
        break;
      case 'toggle-sleep':
        entry.engine.toggleSleep(now);
        break;
      case 'pet':
        entry.engine.pet(now);
        break;
      case 'drag-start':
        entry.engine.pickUp(now);
        break;
      case 'drag-move':
        entry.engine.setPosition(Number(event.x), Number(event.y));
        break;
      case 'drag-end':
        entry.engine.drop(now);
        break;
      case 'ball-grab':
        entry.engine.grabBall(now);
        break;
      case 'ball-move':
        entry.engine.moveBall(Number(event.x), Number(event.y));
        break;
      case 'ball-release':
        entry.engine.releaseBall();
        break;
      case 'stats':
        await showStats(entry);
        break;
      case 'stats-closed':
        statsWindows.delete(name);
        break;
      case 'remove':
        await removePet(name);
        break;
      case 'quit':
        await quitApp();
        break;
      case 'snapshot-done':
        smokeErrors.push(`snapshot ok ${event.path}`);
        break;
      case 'snapshot-failed':
        smokeErrors.push(`snapshot failed ${event.path}: ${event.message}`);
        break;
      default:
        break;
    }
  }

  setInterval(() => {
    for (const name of entries.keys()) flushInbox(name).catch(() => {});
  }, INBOX_INTERVAL_MS);

  // -------------------------------------------------------------------------
  // Tray
  // -------------------------------------------------------------------------

  async function rebuildTray() {
    if (traySetOnce && !TRAY_CAN_REBUILD) return;

    const petIds = await listPetIds();
    const running = new Set(entries.keys());
    const items = [
      { id: 'toggle', text: hidden ? 'Show pets' : 'Hide pets' },
      { text: '-' },
    ];

    if (petIds.length === 0) {
      items.push({ text: 'No pet packs installed', isDisabled: true });
    } else {
      for (const id of petIds) {
        const isRunning = running.has(id);
        items.push({
          id: `add:${id}`,
          text: isRunning ? `${id} (running)` : `Add ${id}`,
          isDisabled: isRunning,
        });
      }
    }

    if (entries.size > 0) {
      items.push({ text: '-' });
      for (const entry of entries.values()) {
        items.push({ id: `remove:${entry.name}`, text: `Remove ${entry.pet.name}` });
      }
    }

    items.push({ text: '-' }, { id: 'quit', text: 'Quit' });

    try {
      await Neutralino.os.setTray({
        icon: `${APP_PATH}/assets/tray-icon.png`,
        menuItems: items,
      });
      traySetOnce = true;
      trayReady = true;
    } catch (error) {
      console.warn('[desktop-pets] tray unavailable:', error && error.message);
    }
  }

  async function togglePets() {
    hidden = !hidden;
    await publishIpc(true);
    await rebuildTray();
  }

  Neutralino.events.on('trayMenuItemClicked', async (event) => {
    const id = event.detail && event.detail.id;
    if (!id) return;
    if (id === 'quit') {
      await quitApp();
      return;
    }
    if (id === 'toggle') {
      await togglePets();
      return;
    }
    if (id.startsWith('add:')) {
      const name = id.slice(4);
      if ((await addPets([name])) > 0) {
        hidden = false;
        await publishIpc(true);
        await rebuildTray();
      }
      return;
    }
    if (id.startsWith('remove:')) {
      const name = id.slice(7);
      const entry = entries.get(name);
      if (!entry) return;
      let choice = 'YES';
      try {
        choice = await Neutralino.os.showMessageBox(
          `Remove ${entry.pet.name}?`,
          'Remove it from the desktop? Its hunger and happiness are saved, so you can add it back from the tray.',
          'YES_NO',
          'QUESTION'
        );
      } catch {
        /* no dialog is fine, just remove it */
      }
      if (choice === 'YES') await removePet(name);
    }
  });

  // -------------------------------------------------------------------------
  // Stats card
  // -------------------------------------------------------------------------

  async function showStats(entry) {
    if (!entry || statsWindows.has(entry.name)) return;

    const petTop =
      entry.engine.y + entry.windowSize.height - entry.pet.bottomPadding - entry.engine.spriteHeight;
    const x = Math.round(
      Math.min(
        Math.max(entry.engine.x + entry.windowSize.width / 2 - STATS_SIZE.width / 2, screenArea.x + 6),
        screenArea.x + screenArea.width - STATS_SIZE.width - 6
      )
    );
    const y = Math.round(
      Math.min(
        Math.max(petTop - STATS_SIZE.height - 8, screenArea.y + 6),
        screenArea.y + screenArea.height - STATS_SIZE.height - 6
      )
    );

    const existing = statsWindows.get(entry.name);
    if (existing) return;

    try {
      await Neutralino.window.create(`/resources/stats.html?wid=${encodeURIComponent(entry.name)}`, {
        width: STATS_SIZE.width,
        height: STATS_SIZE.height,
        x,
        y,
        borderless: true,
        alwaysOnTop: true,
        maximizable: false,
        minimizable: false,
        exitProcessOnClose: true,
        hidden: false,
        processArgs: `--desktop-pets-data-dir=${DATA_DIR}`,
      });
      statsWindows.set(entry.name, true);
    } catch (error) {
      console.warn('[desktop-pets] could not open stats:', error && error.message);
    }
  }

  // -------------------------------------------------------------------------
  // Break reminders (activity based: Neutralino exposes no system idle time)
  // -------------------------------------------------------------------------

  setInterval(() => {
    if (entries.size === 0 || hidden) return;
    const now = Date.now();
    if (now - lastActivityAt >= BREAK.idleResetMs) {
      continuousSince = null;
      lastReminderAt = 0;
      return;
    }
    if (continuousSince === null) {
      continuousSince = now;
      return;
    }
    if (now - continuousSince < BREAK.reminderAfterMs) return;
    if (now - lastReminderAt < BREAK.repeatMs) return;

    lastReminderAt = now;
    const message = BREAK_MESSAGES[Math.floor(Math.random() * BREAK_MESSAGES.length)];
    for (const entry of entries.values()) entry.engine.remind(message, now, BREAK.bubbleMs);
  }, BREAK.pollMs);

  // -------------------------------------------------------------------------
  // Quit
  // -------------------------------------------------------------------------

  async function quitApp() {
    if (quitting) return;
    quitting = true;
    for (const entry of entries.values()) entry.closing = true;
    await saveAllPets();
    await writeJsonFile(RUNNING_FILE, { pets: [] });
    await publishIpc(true);
    setTimeout(() => Neutralino.app.exit(0), 350);
  }

  Neutralino.events.on('windowClose', () => {
    quitApp();
  });

  setInterval(() => {
    if (!quitting) saveAllPets().catch(() => {});
  }, SAVE_INTERVAL_MS);

  // -------------------------------------------------------------------------
  // Boot
  // -------------------------------------------------------------------------

  await ensureDataDir();
  await dbg('data dir ready');
  // On macOS this has to be the only setTray() call, so it waits until the
  // launch pets are known and the menu can include their Remove entries.
  if (TRAY_CAN_REBUILD) await rebuildTray();

  const petIds = await listPetIds();
  await dbg('pets found', JSON.stringify(petIds));
  if (petIds.length === 0) {
    log('no pet packs found in ./pets');
    return;
  }

  // `desktop-pets run <pet...>` passes its selection through this variable; a
  // plain launch reopens whatever was running last time.
  const requested = [
    ...new Set(
      String((await Neutralino.os.getEnv('DESKTOP_PETS_LAUNCH')) || '')
        .split(',')
        .map((id) => id.trim())
        .filter((id) => petIds.includes(id))
    ),
  ];

  const previous = await readJsonFile(RUNNING_FILE);
  let initial =
    requested.length > 0
      ? requested
      : Array.isArray(previous && previous.pets)
        ? previous.pets.filter((id) => petIds.includes(id))
        : [];
  if (initial.length === 0) initial = [petIds.includes('cat') ? 'cat' : petIds[0]];

  await addPets(initial);
  if (!traySetOnce) await rebuildTray();
  await publishIpc(true);

  // This window only hosts the timers and the tray. It has to stay shown
  // (hidden webviews throttle timers to about 1 Hz), so its page is transparent
  // and it shrinks to one pixel in a corner that pets do not use. Each call is
  // independent so a single failure cannot leave the window visible.
  await Neutralino.window.setSize({ width: 1, height: 1 }).catch(() => {});
  await Neutralino.window.move(screenArea.width - 2, screenArea.height - 2).catch(() => {});
  await Neutralino.window.setAlwaysOnTop(false).catch(() => {});

  await dbg('pets started', JSON.stringify([...entries.keys()]));
  log(`running: ${[...entries.keys()].join(', ')}`);

  if (await Neutralino.os.getEnv('DESKTOP_PETS_SMOKE')) {
    runSmoke().catch((error) => console.error('[smoke] failed:', error && error.message));
  }

  // -------------------------------------------------------------------------
  // Smoke harness: drives the real windows and writes their snapshots
  // -------------------------------------------------------------------------

  async function runSmoke() {
    const out =
      (await Neutralino.os.getEnv('DESKTOP_PETS_SMOKE_OUT')) || `${APP_PATH}/.tmp/smoke`;
    await Neutralino.filesystem.createDirectory(out).catch(() => {});
    const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const shot = async (entry, name) => {
      await requestSnapshot(entry, `${out}/${name}.png`);
      await delay(900);
    };

    try {
      await delay(2500);
      const first = [...entries.values()][0];
      const second = [...entries.values()][1];

      for (const entry of entries.values()) await shot(entry, `idle-${entry.name}`);

      if (second) {
        await shot(second, `idle2-${second.name}`);
      }

      first.engine.feed(Date.now());
      await delay(400);
      await shot(first, 'food');

      await delay(1800);
      await shot(first, 'feeding');

      first.engine.play(Date.now());
      await delay(1600);
      await shot(first, 'playing');

      first.engine.startSleep(Date.now(), { silent: true });
      await delay(1200);
      await shot(first, 'sleeping');
      first.engine.wake(Date.now());

      first.engine.stats.hunger = 5;
      first.engine.enterHungry(Date.now());
      await delay(700);
      await shot(first, 'hungry');

      first.engine.pet(Date.now());
      await delay(400);
      await shot(first, 'happy');

      await saveAllPets();

      const report = {
        errors: smokeErrors.filter((line) => !line.startsWith('snapshot ok')),
        notes: smokeErrors.filter((line) => line.startsWith('snapshot ok')),
        pets: [...entries.values()].map((entry) => ({
          name: entry.name,
          state: entry.engine.state,
          stats: entry.engine.getSnapshot(Date.now()).stats,
          x: Math.round(entry.engine.x),
          y: Math.round(entry.engine.y),
        })),
      };
      await writeJsonFile(`${out}/state.json`, report);
      log(`smoke output: ${out}`);
      setTimeout(() => quitApp(), 200);
    } catch (error) {
      console.error('[smoke] error:', error && error.message);
      setTimeout(() => quitApp(), 200);
    }
  }
})().catch(async (error) => {
  const message = (error && (error.stack || error.message)) || String(error);
  console.error('[desktop-pets] controller failed:', message);
  try {
    const dataDir =
      (typeof NL_DATAPATH === 'string' && NL_DATAPATH) || `${NL_PATH}/data`;
    await Neutralino.filesystem.appendFile(`${dataDir}/error.log`, `${message}\n`);
  } catch {
    /* nowhere left to report */
  }
});
