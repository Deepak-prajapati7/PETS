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
  function isValidDataDir(value) {
    return (
      typeof value === 'string' &&
      value.trim() !== '' &&
      !value.includes('\0') &&
      !/[\r\n]/.test(value)
    );
  }

  function dataDirFromArgs(args) {
    for (const arg of Array.isArray(args) ? args : []) {
      const uriMatch = /^--desktop-pets-data-dir-uri=(.+)$/.exec(arg);
      if (uriMatch) {
        try {
          const decoded = decodeURIComponent(uriMatch[1]);
          if (isValidDataDir(decoded)) return decoded;
        } catch {
          /* ignore malformed URI */
        }
      }
      const match = /^--desktop-pets-data-dir=(.+)$/.exec(arg);
      if (match && isValidDataDir(match[1])) return match[1];
    }
    return '';
  }

  const DATA_DIR =
    dataDirFromArgs(window.NL_ARGS) ||
    (typeof NL_DATAPATH === 'string' && isValidDataDir(NL_DATAPATH) && NL_DATAPATH) ||
    `${NL_PATH}/data`;
  const IPC_FILE = `${DATA_DIR}/ipc.json`;
  const INIT_FILE = `${DATA_DIR}/init.json`;
  const STATE_FILE = `${DATA_DIR}/state.json`;
  const RUNNING_FILE = `${DATA_DIR}/running.json`;
  const LOCK_FILE = `${DATA_DIR}/controller.lock`;
  const CONTROL_FILE = `${DATA_DIR}/control.jsonl`;
  let APP_PATH = NL_PATH;
  let PETS_DIR = `${APP_PATH}/pets`;
  let ASSETS_DIR = `${APP_PATH}/assets`;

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
  const STATS_SIZE = { width: 320, height: 250 };
  // Neutralino's macOS tray implementation segfaults the process when
  // os.setTray() is called a second time, so on Darwin the menu is built once
  // and left alone; elsewhere it is rebuilt whenever the running set changes.
  const TRAY_CAN_REBUILD = (typeof NL_OS === 'string' ? NL_OS : '') !== 'Darwin';
  let traySetOnce = false;

  await Neutralino.init();

  const DEBUG = (await Neutralino.os.getEnv('DESKTOP_PETS_DEBUG')) === '1';
  const SMOKE = (await Neutralino.os.getEnv('DESKTOP_PETS_SMOKE')) === '1';
  const dbg = async (...args) => {
    if (!DEBUG) return;
    try {
      await Neutralino.filesystem.appendFile(`${DATA_DIR}/debug.log`, `${args.join(' ')}\n`);
    } catch {
      /* logging is best effort */
    }
  };
  await dbg('init ok');

  const { isSafeId, isCoordinate, isSafeControllerEvent } =
    await PetsModules.loadModule('/src/ipc-validation.js');
  const { PetEngine, createStats, applyOfflineDecay, clamp, round1 } =
    await PetsModules.loadModule('/src/pet-engine.js');
  await dbg('engine loaded');
  const loader = await PetsModules.loadModule('/src/pet-loader.js');
  await dbg('loader loaded');

  const entries = new Map();
  const statsWindows = new Map();
  let menuSeq = 0;
  let activeMenu = null;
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

  async function resolveAppPaths() {
    for (const candidate of [NL_PATH, `${NL_PATH}/../Resources`]) {
      try {
        const stats = await Neutralino.filesystem.getStats(`${candidate}/pets`);
        if (stats && stats.isDirectory) {
          APP_PATH = candidate;
          PETS_DIR = `${candidate}/pets`;
          ASSETS_DIR = `${candidate}/assets`;
          return;
        }
      } catch {
        /* try next candidate */
      }
    }
  }

  async function isControllerPidAlive(pid) {
    if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0 || pid > 100000000) {
      return false;
    }
    try {
      if (NL_OS === 'Windows') {
        const res = await Neutralino.os.execCommand(`tasklist /FI "PID eq ${pid}" /NH`);
        const out = String((res && res.stdOut) || '').toLowerCase();
        return (
          out.includes(String(pid)) &&
          (out.includes('desktop-pets') ||
            out.includes('desktop pets') ||
            out.includes('neutralino'))
        );
      }
      const res = await Neutralino.os.execCommand(`ps -p ${pid} -o comm=`);
      const out = String((res && res.stdOut) || '').trim().toLowerCase();
      return Boolean(res && res.exitCode === 0 && out);
    } catch {
      return false;
    }
  }

  async function acquireSingleInstanceLock() {
    let myPid = 0;
    try {
      if (typeof Neutralino.app.getProcessId === 'function') {
        myPid = await Neutralino.app.getProcessId();
      }
    } catch {
      myPid = 0;
    }

    const existing = await readJsonFile(LOCK_FILE);
    if (existing && typeof existing.pid === 'number' && existing.pid !== myPid) {
      const alive = await isControllerPidAlive(existing.pid);
      if (alive) {
        try {
          await Neutralino.filesystem.appendFile(
            CONTROL_FILE,
            `${JSON.stringify({ type: 'show-pets' })}\n`
          );
        } catch {
          /* best-effort focus signal */
        }
        return false;
      }
    }

    const token = `${myPid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    await writeJsonFile(LOCK_FILE, { pid: myPid, token, startedAt: Date.now() });
    await new Promise((resolve) => setTimeout(resolve, 40));
    const check = await readJsonFile(LOCK_FILE);
    if (check && check.token && check.token !== token) {
      return false;
    }
    return true;
  }

  async function releaseSingleInstanceLock() {
    try {
      await Neutralino.filesystem.remove(LOCK_FILE);
    } catch {
      /* already gone */
    }
    try {
      await Neutralino.filesystem.remove(CONTROL_FILE);
    } catch {
      /* already gone */
    }
  }

  function fileLabel(file) {
    const parts = String(file || '').split(/[\\/]/);
    return parts[parts.length - 1] || 'file';
  }

  async function ensureDataDir() {
    try {
      await Neutralino.filesystem.createDirectory(DATA_DIR);
    } catch {
      /* already there */
    }
  }

  async function readJsonFile(file) {
    let text;
    try {
      text = await Neutralino.filesystem.readFile(file);
    } catch {
      return null;
    }
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch (error) {
      console.warn(`[desktop-pets] invalid JSON in ${fileLabel(file)}: ${error && error.message}`);
      return null;
    }
  }

  async function writeJsonFile(file, value) {
    try {
      await Neutralino.filesystem.writeFile(file, JSON.stringify(value));
    } catch (error) {
      console.warn(`[desktop-pets] could not write ${fileLabel(file)}: ${error && error.message}`);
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
      .filter((item) => item.type === undefined || item.type === 'DIRECTORY')
      .map((item) => item.entry || String(item.path || '').split(/[\\/]/).pop())
      .filter((name) => isSafeId(name))
      .sort((a, b) => a.localeCompare(b));
  }

  function readPngHeaderSize(buffer) {
    const bytes = new Uint8Array(buffer);
    if (bytes.length < 24) throw new Error('file is too short to be a PNG');
    const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    for (let i = 0; i < sig.length; i += 1) {
      if (bytes[i] !== sig[i]) throw new Error('not a PNG file');
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return {
      width: view.getUint32(16, false),
      height: view.getUint32(20, false),
    };
  }

  async function loadPetPack(id) {
    if (!isSafeId(id)) {
      throw new Error(`invalid pet name "${String(id)}"`);
    }
    const configPath = `${PETS_DIR}/${id}/pet.json`;
    let raw;
    try {
      const cfgStats = await Neutralino.filesystem.getStats(configPath);
      if (!cfgStats.isFile || cfgStats.size > loader.LIMITS.configBytes) {
        throw new Error('pet.json is missing or too large');
      }
      raw = JSON.parse(await Neutralino.filesystem.readFile(configPath));
    } catch (error) {
      throw new Error(`could not read pets/${id}/pet.json: ${error && error.message}`);
    }
    const pet = loader.validatePet(raw, { id });
    let totalBytes = 0;
    for (const [state, anim] of Object.entries(pet.animations)) {
      const sheetPath = `${PETS_DIR}/${id}/${anim.file}`;
      let stats;
      try {
        stats = await Neutralino.filesystem.getStats(sheetPath);
      } catch {
        throw new Error(`animations.${state}.file is missing: ${anim.file}`);
      }
      if (!stats.isFile || stats.size === 0) {
        throw new Error(`animations.${state}.file is empty: ${anim.file}`);
      }
      if (stats.size > loader.LIMITS.sheetBytes) {
        throw new Error(`animations.${state}.file exceeds size limit`);
      }
      totalBytes += stats.size;
      if (totalBytes > loader.LIMITS.packBytes) {
        throw new Error('pet pack exceeds total sprite size limit');
      }
      const header = await Neutralino.filesystem.readBinaryFile(sheetPath, { pos: 0, size: 24 });
      const size = readPngHeaderSize(header);
      const expectedWidth = pet.frameWidth * anim.frames;
      if (size.width !== expectedWidth || size.height !== pet.frameHeight) {
        throw new Error(
          `animations.${state}.file is ${size.width}x${size.height}, expected ${expectedWidth}x${pet.frameHeight}`
        );
      }
      if (size.width * size.height > loader.LIMITS.sheetPixels) {
        throw new Error(`animations.${state}.file exceeds pixel limit`);
      }
    }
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
    let raw = null;
    let text = '';
    try {
      text = await Neutralino.filesystem.readFile(STATE_FILE);
    } catch {
      text = '';
    }
    if (text) {
      try {
        raw = JSON.parse(text);
      } catch (error) {
        const backup = `${STATE_FILE}.corrupt-${Date.now()}`;
        try {
          await Neutralino.filesystem.move(STATE_FILE, backup);
          console.warn('[desktop-pets] state.json was invalid; backed it up before resetting');
        } catch {
          console.warn(`[desktop-pets] state.json was invalid: ${error && error.message}`);
        }
      }
    }
    const pets = {};
    if (raw && raw.pets && typeof raw.pets === 'object' && !Array.isArray(raw.pets)) {
      for (const [name, entry] of Object.entries(raw.pets)) {
        if (!Object.hasOwn(raw.pets, name) || !isSafeId(name)) continue;
        const normalized = normalizeEntry(entry);
        if (normalized) pets[name] = normalized;
      }
    }
    return { version: 1, pets };
  }

  let savePromise = null;
  let saveQueued = false;

  async function saveAllPets() {
    if (entries.size === 0) return;
    if (savePromise) {
      saveQueued = true;
      await savePromise;
      return;
    }
    savePromise = (async () => {
      do {
        saveQueued = false;
        const state = await readState();
        const now = Date.now();
        for (const entry of entries.values()) {
          state.pets[entry.name] = entry.engine.getSaveData(now);
        }
        await writeJsonFile(STATE_FILE, state);
      } while (saveQueued);
    })();
    try {
      await savePromise;
    } finally {
      savePromise = null;
    }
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
    const document = { pets, beat, quitting, menu: activeMenu };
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
      if (!isSafeId(name) || entries.has(name)) continue;
      closingPets.delete(name);

      let pet;
      try {
        pet = await loadPetPack(name);
      } catch (error) {
        console.error(`[desktop-pets] ${error && error.message}`);
        continue;
      }

      const windowSize = loader.getWindowSize(pet);
      const saved = Object.hasOwn(state.pets, name) ? state.pets[name] : null;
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

      await publishInit();
      await dbg('created init.json for', name);
      const created = await createPetWindow(entry);
      if (!created) {
        entries.delete(name);
        await publishInit();
        continue;
      }
      added += 1;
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
        // Keep the app on the same data folder the controller uses (URI-encoded
        // so spaces in paths like "Application Support" are never split by Neutralino).
        processArgs: `--desktop-pets-data-dir-uri=${encodeURIComponent(DATA_DIR)}`,
      });
      log(`${entry.pet.name} window created`);
      await dbg('window created for', entry.name);
      return true;
    } catch (error) {
      if (SMOKE) smokeErrors.push(`window create failed: ${error && error.message}`);
      console.error('[desktop-pets] could not create window:', error && error.message);
      await dbg('window create failed', String(error && error.message));
      return false;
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
    if (activeMenu && activeMenu.name === name) activeMenu = null;
    await saveAllPets();
    await rememberRunning();
    await rebuildTray();
    await publishIpc(true);
    log(`removed ${name}`);
  }

  // -------------------------------------------------------------------------
  // Simulation loop
  // -------------------------------------------------------------------------

  let tickInFlight = false;
  const simulationTimer = setInterval(async () => {
    if (quitting || tickInFlight || entries.size === 0) return;
    tickInFlight = true;
    try {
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
    } catch (error) {
      console.warn('[desktop-pets] simulation tick error:', error && error.message);
    } finally {
      tickInFlight = false;
    }
  }, BEHAVIOR_INTERVAL_MS);

  // -------------------------------------------------------------------------
  // Inbox: everything a pet window wants done
  // -------------------------------------------------------------------------

  async function flushInbox(name) {
    if (!isSafeId(name)) return;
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
    if (!entry || entry.closing || !isSafeControllerEvent(event)) return;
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
        if (isCoordinate(event.x) && isCoordinate(event.y)) {
          entry.engine.setPosition(event.x, event.y);
        }
        break;
      case 'drag-end':
        entry.engine.drop(now);
        break;
      case 'ball-grab':
        entry.engine.grabBall(now);
        break;
      case 'ball-move':
        if (isCoordinate(event.x) && isCoordinate(event.y)) {
          entry.engine.moveBall(event.x, event.y);
        }
        break;
      case 'ball-release':
        entry.engine.releaseBall();
        break;
      case 'context-menu':
        await showContextMenu(entry);
        break;
      case 'menu-closed':
        if (activeMenu && event.seq === activeMenu.seq) {
          activeMenu = null;
          await publishIpc(true);
        }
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
        if (SMOKE && typeof event.path === 'string') {
          smokeErrors.push(`snapshot ok ${event.path}`);
        }
        break;
      case 'snapshot-failed':
        if (SMOKE && typeof event.path === 'string') {
          smokeErrors.push(`snapshot failed ${event.path}: ${event.message}`);
        }
        break;
      default:
        break;
    }
  }

  async function flushControl() {
    let text;
    try {
      text = await Neutralino.filesystem.readFile(CONTROL_FILE);
    } catch {
      return;
    }
    if (!text || !text.trim()) return;
    try {
      await Neutralino.filesystem.writeFile(CONTROL_FILE, '');
    } catch {
      /* next pass will drain */
    }
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        continue;
      }
      if (event && event.type === 'quit') {
        await quitApp();
        return;
      }
      if (event && event.type === 'show-pets' && hidden) {
        await togglePets();
        continue;
      }
      if (event && event.type === 'add-pets' && Array.isArray(event.pets) && event.pets.length <= 32) {
        const names = [...new Set(event.pets.filter((name) => isSafeId(name)))];
        if (names.length > 0 && (await addPets(names)) > 0) {
          hidden = false;
          await publishIpc(true);
          await rebuildTray();
        }
        continue;
      }
      if (event && event.type === 'remove-pets' && Array.isArray(event.pets) && event.pets.length <= 32) {
        const names = [...new Set(event.pets.filter((name) => isSafeId(name)))];
        for (const name of names) await removePet(name);
        continue;
      }
      if (event && event.type === 'remove-all') {
        for (const name of [...entries.keys()]) await removePet(name);
      }
    }
  }

  let inboxInFlight = false;
  const inboxTimer = setInterval(async () => {
    if (quitting || inboxInFlight) return;
    inboxInFlight = true;
    try {
      await flushControl();
      for (const name of [...entries.keys()]) {
        await flushInbox(name);
      }
    } catch (error) {
      console.warn('[desktop-pets] inbox poll error:', error && error.message);
    } finally {
      inboxInFlight = false;
    }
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

    items.push({ text: '-' }, { id: 'quit', text: 'Quit Desktop Pets' });

    try {
      await Neutralino.os.setTray({
        icon: `${ASSETS_DIR}/tray-icon.png`,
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
  // Context menu & stats card (separate borderless popups so pet windows
  // never resize via setSize, which strips borderless mode on macOS)
  // -------------------------------------------------------------------------

  const MENU_SIZE = { width: 216, height: 328 };

  async function showContextMenu(entry) {
    if (!entry) return;
    menuSeq += 1;
    const seq = menuSeq;
    activeMenu = {
      name: entry.name,
      seq,
      sleeping: Boolean(entry.snapshot && entry.snapshot.sleeping),
    };
    await publishIpc(true);

    const petTop =
      entry.engine.y + entry.windowSize.height - entry.pet.bottomPadding - entry.engine.spriteHeight;
    const x = Math.round(
      Math.min(
        Math.max(
          entry.engine.x + entry.windowSize.width / 2 - MENU_SIZE.width / 2,
          screenArea.x + 6
        ),
        screenArea.x + screenArea.width - MENU_SIZE.width - 6
      )
    );
    const preferredY = petTop - MENU_SIZE.height - 6;
    const y = Math.round(
      preferredY >= screenArea.y + 6
        ? preferredY
        : Math.min(
            Math.max(petTop, screenArea.y + 6),
            screenArea.y + screenArea.height - MENU_SIZE.height - 6
          )
    );

    try {
      await Neutralino.window.create(`/resources/pet-menu.html?wid=${encodeURIComponent(entry.name)}`, {
        width: MENU_SIZE.width,
        height: MENU_SIZE.height,
        x,
        y,
        borderless: true,
        alwaysOnTop: true,
        maximizable: false,
        minimizable: false,
        exitProcessOnClose: false,
        hidden: false,
        processArgs: `--desktop-pets-data-dir-uri=${encodeURIComponent(DATA_DIR)}`,
      });
    } catch (error) {
      if (activeMenu && activeMenu.seq === seq) {
        activeMenu = null;
        await publishIpc(true);
      }
      console.warn('[desktop-pets] could not open context menu:', error && error.message);
    }
  }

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

    statsWindows.set(entry.name, true);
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
        exitProcessOnClose: false,
        hidden: false,
        processArgs: `--desktop-pets-data-dir-uri=${encodeURIComponent(DATA_DIR)}`,
      });
    } catch (error) {
      statsWindows.delete(entry.name);
      console.warn('[desktop-pets] could not open stats:', error && error.message);
    }
  }

  // -------------------------------------------------------------------------
  // Break reminders (activity based: Neutralino exposes no system idle time)
  // -------------------------------------------------------------------------

  const breakTimer = setInterval(() => {
    if (quitting || entries.size === 0 || hidden) return;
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

  const saveTimer = setInterval(() => {
    if (!quitting) {
      saveAllPets().catch((error) => {
        console.warn('[desktop-pets] auto-save failed:', error && error.message);
      });
    }
  }, SAVE_INTERVAL_MS);

  function clearTimers() {
    clearInterval(simulationTimer);
    clearInterval(inboxTimer);
    clearInterval(breakTimer);
    clearInterval(saveTimer);
  }

  async function quitApp() {
    if (quitting) return;
    quitting = true;
    hidden = false;
    clearTimers();
    for (const entry of entries.values()) entry.closing = true;
    await rememberRunning();
    await saveAllPets();
    await publishIpc(true);
    setTimeout(async () => {
      await releaseSingleInstanceLock();
      Neutralino.app.exit(0);
    }, 650);
  }

  Neutralino.events.on('windowClose', () => {
    quitApp();
  });

  // -------------------------------------------------------------------------
  // Boot
  // -------------------------------------------------------------------------

  await ensureDataDir();
  await resolveAppPaths();
  if (!(await acquireSingleInstanceLock())) {
    clearTimers();
    await dbg('another controller instance is already running');
    Neutralino.app.exit(0);
    return;
  }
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
  const launchArg = (Array.isArray(window.NL_ARGS) ? window.NL_ARGS : []).find((arg) =>
    typeof arg === 'string' && arg.startsWith('--desktop-pets-launch=')
  );
  const launchSelection = launchArg
    ? launchArg.slice('--desktop-pets-launch='.length)
    : String((await Neutralino.os.getEnv('DESKTOP_PETS_LAUNCH')) || '');
  const requested = [
    ...new Set(
      launchSelection
        .split(',')
        .map((id) => id.trim())
        .filter((id) => isSafeId(id) && petIds.includes(id))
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

  if (SMOKE) {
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
  const message = (error && error.message) || String(error);
  console.error('[desktop-pets] controller failed:', message);
  try {
    let customDir = '';
    for (const arg of Array.isArray(window.NL_ARGS) ? window.NL_ARGS : []) {
      const uriMatch = /^--desktop-pets-data-dir-uri=(.+)$/.exec(arg);
      if (uriMatch) {
        try {
          const decoded = decodeURIComponent(uriMatch[1]);
          if (!decoded.includes('\0')) {
            customDir = decoded;
            break;
          }
        } catch {
          /* ignore */
        }
      }
      const match = /^--desktop-pets-data-dir=(.+)$/.exec(arg);
      if (match && !match[1].includes('\0')) {
        customDir = match[1];
        break;
      }
    }
    const dataDir =
      customDir || (typeof NL_DATAPATH === 'string' && NL_DATAPATH) || `${NL_PATH}/data`;
    await Neutralino.filesystem.appendFile(`${dataDir}/error.log`, `${message}\n`);
  } catch {
    /* nowhere left to report */
  }
});
