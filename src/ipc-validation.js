'use strict';

/**
 * Shared identifier, coordinate and IPC payload validation.
 *
 * Plain JavaScript with no Node built-ins or eval so it runs in Node, inside
 * the Neutralino controller (via PetsModules), and directly in strict-CSP
 * renderer windows (<script src="/src/ipc-validation.js">).
 */

(function (root) {
  const SAFE_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
  const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
  const MAX_COORDINATE = 100000;

  const PET_ACTIONS = Object.freeze([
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
  const PET_ACTION_SET = new Set(PET_ACTIONS);

  const CONTROLLER_EVENTS = Object.freeze([
    ...PET_ACTIONS,
    'ready',
    'activity',
    'drag-move',
    'ball-move',
    'stats',
    'stats-closed',
    'menu-closed',
    'remove',
    'quit',
    'snapshot-done',
    'snapshot-failed',
  ]);
  const CONTROLLER_EVENT_SET = new Set(CONTROLLER_EVENTS);

  function isSafeId(value) {
    if (typeof value !== 'string') return false;
    if (!SAFE_ID.test(value)) return false;
    return !FORBIDDEN_KEYS.has(value.toLowerCase());
  }

  function isCoordinate(value) {
    return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= MAX_COORDINATE;
  }

  function safeAction(payload) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
    if (typeof payload.type !== 'string' || !PET_ACTION_SET.has(payload.type)) return null;
    return { type: payload.type };
  }

  function isPlainObject(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
  }

  function isSafeControllerEvent(payload) {
    if (!isPlainObject(payload)) return false;
    return typeof payload.type === 'string' && CONTROLLER_EVENT_SET.has(payload.type);
  }

  function isSafeDataDir(value) {
    if (typeof value !== 'string') return false;
    const trimmed = value.trim();
    if (!trimmed || trimmed.includes('\0') || /[\r\n]/.test(trimmed)) return false;
    return true;
  }

  function isSafeSnapshotPath(value) {
    if (typeof value !== 'string') return false;
    const trimmed = value.trim();
    if (!trimmed || trimmed.includes('\0') || /[\r\n]/.test(trimmed)) return false;
    if (!trimmed.toLowerCase().endsWith('.png')) return false;
    const parts = trimmed.split(/[\\/]/);
    if (parts.some((part) => part === '..')) return false;
    return true;
  }

  const exported = Object.freeze({
    SAFE_ID,
    MAX_COORDINATE,
    PET_ACTIONS,
    CONTROLLER_EVENTS,
    isSafeId,
    isCoordinate,
    safeAction,
    isPlainObject,
    isSafeControllerEvent,
    isSafeDataDir,
    isSafeSnapshotPath,
  });

  if (typeof module === 'object' && module.exports) {
    module.exports = exported;
  } else if (root) {
    root.DesktopPetsValidation = exported;
  }
})(typeof window !== 'undefined' ? window : globalThis);
