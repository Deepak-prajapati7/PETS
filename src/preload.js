'use strict';

/**
 * Preload bridge. The renderer is sandboxed and has no Node access; it only
 * gets this small, explicit API.
 */

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld(
  'desktopPets',
  Object.freeze({
    /** Pet config, sprite URLs and the first state snapshot. */
    init: () => ipcRenderer.invoke('pet:init'),

    /** Feed, play, sleep, petting, dragging, context menu and ball actions. */
    action: (payload) => ipcRenderer.invoke('pet:action', payload),

    /** Subscribe to engine snapshots. */
    onState: (callback) => {
      if (typeof callback !== 'function') return;
      ipcRenderer.on('pet:state', (_event, snapshot) => callback(snapshot));
    },

    /** High-frequency ball dragging uses fire-and-forget messages. */
    moveBall: (x, y) => ipcRenderer.send('pet:ball-move', { x: Number(x), y: Number(y) }),
    releaseBall: () => ipcRenderer.send('pet:ball-release'),
  })
);
