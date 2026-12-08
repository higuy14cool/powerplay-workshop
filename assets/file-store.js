/* Files the Architect is given live in the browser's own database, not in the
   chat log: a video or a big archive can be any size there, while the chat keeps
   only a key. Object URLs are cached so a restored chat paints instantly. */
(function () {
  const DB = "powerplay-files";
  const STORE = "files";
  const urls = new Map();
  let dbPromise = null;

  function openDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error("IndexedDB unavailable"));
      req.onblocked = () => reject(new Error("IndexedDB blocked"));
    });
    return dbPromise;
  }

  function newKey() {
    return "f" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  async function put(blob, meta) {
    const db = await openDb();
    const key = newKey();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put({ blob, meta: meta || {}, added: Date.now() }, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error("save failed"));
      tx.onabort = () => reject(tx.error || new Error("save aborted"));
    });
    return key;
  }

  async function get(key) {
    if (!key) return null;
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readonly");
      const req = tx.objectStore(STORE).get(key);
      req.onsuccess = () => {
        const row = req.result;
        resolve(row && row.blob ? row.blob : null);
      };
      req.onerror = () => reject(req.error || new Error("read failed"));
    });
  }

  /* A file the chat points at: a URL for the tab to show, or null when the file
     was saved in another browser and is not on this device. */
  async function url(key) {
    if (!key) return null;
    if (urls.has(key)) return urls.get(key);
    try {
      const blob = await get(key);
      if (!blob) return null;
      const made = URL.createObjectURL(blob);
      urls.set(key, made);
      return made;
    } catch (err) {
      return null;
    }
  }

  async function del(key) {
    if (!key) return;
    if (urls.has(key)) {
      URL.revokeObjectURL(urls.get(key));
      urls.delete(key);
    }
    try {
      const db = await openDb();
      await new Promise((resolve) => {
        const tx = db.transaction(STORE, "readwrite");
        tx.objectStore(STORE).delete(key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      });
    } catch (err) {
      /* nothing to clean up */
    }
  }

  async function usage() {
    try {
      const est = await navigator.storage.estimate();
      return { used: est.usage || 0, quota: est.quota || 0 };
    } catch (err) {
      return { used: 0, quota: 0 };
    }
  }

  window.PowerplayFiles = { put, get, url, del, usage, supported: !!window.indexedDB };
})();
