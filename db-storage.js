/*
 * Database-backed storage for Bar Stock Check.
 * Loaded first in <head>, before the app reads its saved data.
 * The app still calls localStorage.getItem/setItem for its own keys; this file routes those
 * keys (bar-stock-check-*) to the local SQLite database through server.mjs instead.
 * - Inventory is never kept in the browser's own storage, because several accounts may share a browser.
 * - If the database cannot be read, getItem throws, so the app shows its "data could not be read"
 *   warning and blocks changes instead of treating inventory as empty.
 * - If a save fails, setItem throws, so the app shows its "could not save" warning.
 * - When the page is opened without the server's database API, the browser's own storage is used.
 */
(() => {
  const PREFIX = 'bar-stock-check-';
  const proto = Storage.prototype;
  const nativeGet = proto.getItem, nativeSet = proto.setItem, nativeRemove = proto.removeItem;
  const managed = (storage, key) => storage === window.localStorage && typeof key === 'string' && key.startsWith(PREFIX);

  function request(method, url, body) {
    const xhr = new XMLHttpRequest();
    xhr.open(method, url, false); // synchronous on purpose: the app reads and writes storage synchronously
    if (body !== undefined) xhr.setRequestHeader('Content-Type', 'application/json');
    xhr.send(body);
    return xhr;
  }

  let mode = 'browser', cache = {}, loadFailed = false;
  try {
    const xhr = request('GET', '/api/storage');
    if (xhr.status === 401) {
      // The session ended (or never started): go to the sign-in page instead of showing an empty app.
      location.replace('/login');
      mode = 'database';
      loadFailed = true;
    } else if (xhr.status === 200) {
      mode = 'database';
      cache = JSON.parse(xhr.responseText).items || {};
      // Older copies kept in this browser are never imported or kept: several accounts can share one
      // browser, and each account must only ever see its own data.
      for (let index = localStorage.length - 1; index >= 0; index--) {
        const key = localStorage.key(index);
        if (key && key.startsWith(PREFIX)) nativeRemove.call(localStorage, key);
      }
    } else if (xhr.status !== 404) {
      mode = 'database';
      loadFailed = true;
    }
  } catch {
    if (location.protocol.startsWith('http')) { mode = 'database'; loadFailed = true; }
  }

  window.BarStockStorage = { mode: () => mode, loadFailed: () => loadFailed };
  if (mode !== 'database') {
    document.addEventListener('DOMContentLoaded', () => {
      const note = document.getElementById('storage-mode-note');
      if (note) note.innerHTML = '<strong>Storage:</strong> The local database server is not running, so inventory is stored only in this browser. Start it with npm start.';
    });
    return;
  }

  proto.getItem = function (key) {
    if (!managed(this, key)) return nativeGet.call(this, key);
    if (loadFailed) throw new Error('The inventory database could not be read.');
    return Object.prototype.hasOwnProperty.call(cache, key) ? cache[key] : null;
  };
  proto.setItem = function (key, value) {
    if (!managed(this, key)) return nativeSet.call(this, key, value);
    if (loadFailed) throw new Error('The inventory database could not be read, so changes are blocked.');
    const text = String(value);
    const xhr = request('PUT', `/api/storage/${encodeURIComponent(key)}`, text);
    if (xhr.status === 401) { location.replace('/login'); throw new Error('Your session ended. Sign in again; this change was not saved.'); }
    if (xhr.status !== 200) throw new Error('The inventory database did not confirm the save.');
    cache[key] = text;
  };
  proto.removeItem = function (key) {
    if (!managed(this, key)) return nativeRemove.call(this, key);
    throw new Error('Removing inventory records from the database is not supported from the page.');
  };
})();
