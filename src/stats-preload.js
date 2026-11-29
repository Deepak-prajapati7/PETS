'use strict';

/**
 * Preload bridge for the stats card window. It can only read the pet it was
 * opened for, and close itself.
 */

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld(
  'desktopPetsStats',
  Object.freeze({
    get: () => ipcRenderer.invoke('pet:stats'),
    close: () => ipcRenderer.send('pet:stats-close'),
  })
);
