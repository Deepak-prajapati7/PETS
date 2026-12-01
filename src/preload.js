'use strict';

/**
 * Preload bridge. The renderer is sandboxed and has no Node access; it only
 * gets this small, explicit API.
 *
 * Everything crossing the bridge is checked here as well as in the main
 * process: the renderer is the least trusted part of the app, so a bug there
 * must not turn into a crash or a nonsense action.
 */

const { contextBridge, ipcRenderer } = require('electron');

/** Actions the main process understands. Keep in sync with `setupIpc()`. */
const ACTIONS = Object.freeze([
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

// Nothing on a real display is anywhere near this; larger values mean a broken
// renderer or a malicious sender.
const MAX_COORDINATE = 100000;

function isCoordinate(value) {
  return Number.isFinite(value) && Math.abs(value) <= MAX_COORDINATE;
}

/** A plain `{ type }` object for a known action, or null. */
function safeAction(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  if (typeof payload.type !== 'string' || !ACTIONS.includes(payload.type)) return null;
  return { type: payload.type };
}

contextBridge.exposeInMainWorld(
  'desktopPets',
  Object.freeze({
    /** Pet config, sprite URLs and the first state snapshot. */
    init: () => ipcRenderer.invoke('pet:init'),

    /** Feed, play, sleep, petting, dragging, context menu and ball actions. */
    action: (payload) => {
      const safe = safeAction(payload);
      if (!safe) return Promise.resolve({ ok: false, error: 'invalid action' });
      return ipcRenderer.invoke('pet:action', safe);
    },

    /** Subscribe to engine snapshots. */
    onState: (callback) => {
      if (typeof callback !== 'function') return;
      ipcRenderer.on('pet:state', (_event, snapshot) => callback(snapshot));
    },

    /** High-frequency ball dragging uses fire-and-forget messages. */
    moveBall: (x, y) => {
      const px = Number(x);
      const py = Number(y);
      if (!isCoordinate(px) || !isCoordinate(py)) return;
      ipcRenderer.send('pet:ball-move', { x: px, y: py });
    },
    releaseBall: () => ipcRenderer.send('pet:ball-release'),
  })
);
