/**
 * Dual-mode Comparison History Store:
 * - In macOS Native App (DocCompare.app): persists metadata & snapshots to
 *   ~/Library/Application Support/DocCompare/ via WKScriptMessageHandler ('nativeBridge'),
 *   re-reading live files from disk paths when available and falling back to saved snapshots.
 * - In Standalone Browser (index.html): persists metadata & parsed document snapshots in IndexedDB.
 */
(function (global) {
  'use strict';

  const DB_NAME = 'DocCompareHistoryDB';
  const DB_VERSION = 1;
  const STORE_META = 'history_meta';
  const STORE_SNAP = 'history_snapshots';
  const MAX_UNPINNED_ITEMS = 40;

  let cachedList = [];
  const listeners = new Set();

  function hasMacBridge() {
    return Boolean(
      window.webkit &&
        window.webkit.messageHandlers &&
        window.webkit.messageHandlers.nativeBridge
    );
  }

  function hasWinBridge() {
    return Boolean(
      window.chrome &&
        window.chrome.webview &&
        typeof window.chrome.webview.postMessage === 'function'
    );
  }

  function hasNativeBridge() {
    return hasMacBridge() || hasWinBridge();
  }

  function postNative(msg) {
    if (hasMacBridge()) {
      window.webkit.messageHandlers.nativeBridge.postMessage(msg);
    } else if (hasWinBridge()) {
      window.chrome.webview.postMessage(msg);
    }
  }

  function notifyListeners() {
    const sorted = sortEntries(cachedList);
    cachedList = sorted;
    listeners.forEach((fn) => {
      try {
        fn(sorted);
      } catch (_) {}
    });
  }

  function sortEntries(list) {
    return list.slice().sort((a, b) => {
      if (Boolean(a.pinned) !== Boolean(b.pinned)) {
        return a.pinned ? -1 : 1;
      }
      return (b.updatedAt || 0) - (a.updatedAt || 0);
    });
  }

  /**
   * Build deterministic deduplication key for a pair of compared documents.
   */
  function makeEntryId(leftDoc, rightDoc) {
    if (leftDoc.filePath && rightDoc.filePath) {
      return 'path:' + leftDoc.filePath + '||' + rightDoc.filePath;
    }
    // For browser-dropped files or pasted snippets: combine names + lightweight content signature
    const sigA = docSignature(leftDoc);
    const sigB = docSignature(rightDoc);
    return `snap:${leftDoc.fileName}(${sigA})||${rightDoc.fileName}(${sigB})`;
  }

  function docSignature(doc) {
    let raw = '';
    if (doc.kind === 'table' && doc.sheets) {
      raw = doc.sheets.map((s) => `${s.name}:${s.rows.length}`).join(',') + '|';
      const firstRows = (doc.sheets[0] && doc.sheets[0].rows.slice(0, 5)) || [];
      raw += JSON.stringify(firstRows);
    } else if (doc.text != null) {
      raw = `${doc.text.length}|${doc.text.slice(0, 256)}|${doc.text.slice(-128)}`;
    } else if (doc.blocks) {
      raw = `${doc.blocks.length}|` + JSON.stringify(doc.blocks.slice(0, 4));
    }
    // FNV-1a 32-bit hash
    let h = 0x811c9dc5;
    for (let i = 0; i < raw.length; i++) {
      h ^= raw.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16);
  }

  function stripDocForSnapshot(doc) {
    if (!doc) return null;
    // Keep clean serializable fields of parsed document model
    return {
      kind: doc.kind,
      formatLabel: doc.formatLabel,
      fileName: doc.fileName,
      filePath: doc.filePath || null,
      ext: doc.ext || null,
      sheets: doc.sheets || undefined,
      blocks: doc.blocks || undefined,
      text: doc.text != null ? doc.text : undefined,
      prettyJson: doc.prettyJson != null ? doc.prettyJson : undefined,
    };
  }

  // =========================================================
  // IndexedDB Backend (for Standalone Web / Browser Fallback)
  // =========================================================
  let dbPromise = null;
  function openIdb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      if (!global.indexedDB) {
        reject(new Error('IndexedDB unavailable'));
        return;
      }
      const req = global.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains(STORE_META)) {
          db.createObjectStore(STORE_META, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORE_SNAP)) {
          db.createObjectStore(STORE_SNAP, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbPromise;
  }

  async function idbLoadAllMeta() {
    try {
      const db = await openIdb();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_META, 'readonly');
        const req = tx.objectStore(STORE_META).getAll();
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => reject(req.error);
      });
    } catch (_) {
      return [];
    }
  }

  async function idbSaveRecord(meta, snapshot) {
    try {
      const db = await openIdb();
      await new Promise((resolve, reject) => {
        const tx = db.transaction([STORE_META, STORE_SNAP], 'readwrite');
        tx.objectStore(STORE_META).put(meta);
        if (snapshot) {
          tx.objectStore(STORE_SNAP).put({ id: meta.id, leftDoc: snapshot.leftDoc, rightDoc: snapshot.rightDoc });
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      await idbPruneOldRecords();
    } catch (_) {}
  }

  async function idbPruneOldRecords() {
    const all = sortEntries(await idbLoadAllMeta());
    let unpinnedCount = 0;
    const toDelete = [];
    for (const item of all) {
      if (item.pinned) continue;
      unpinnedCount++;
      if (unpinnedCount > MAX_UNPINNED_ITEMS) {
        toDelete.push(item.id);
      }
    }
    if (toDelete.length === 0) return;
    try {
      const db = await openIdb();
      await new Promise((resolve) => {
        const tx = db.transaction([STORE_META, STORE_SNAP], 'readwrite');
        for (const id of toDelete) {
          tx.objectStore(STORE_META).delete(id);
          tx.objectStore(STORE_SNAP).delete(id);
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    } catch (_) {}
  }

  async function idbGetSnapshot(id) {
    try {
      const db = await openIdb();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_SNAP, 'readonly');
        const req = tx.objectStore(STORE_SNAP).get(id);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
      });
    } catch (_) {
      return null;
    }
  }

  async function idbDeleteRecord(id) {
    try {
      const db = await openIdb();
      await new Promise((resolve) => {
        const tx = db.transaction([STORE_META, STORE_SNAP], 'readwrite');
        tx.objectStore(STORE_META).delete(id);
        tx.objectStore(STORE_SNAP).delete(id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    } catch (_) {}
  }

  async function idbClearAll(keepPinned) {
    try {
      const all = await idbLoadAllMeta();
      const db = await openIdb();
      await new Promise((resolve) => {
        const tx = db.transaction([STORE_META, STORE_SNAP], 'readwrite');
        for (const item of all) {
          if (keepPinned && item.pinned) continue;
          tx.objectStore(STORE_META).delete(item.id);
          tx.objectStore(STORE_SNAP).delete(item.id);
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    } catch (_) {}
  }

  // =========================================================
  // Public Unified API
  // =========================================================
  async function init() {
    if (hasNativeBridge()) {
      postNative({ action: 'requestHistoryList' });
    } else {
      cachedList = sortEntries(await idbLoadAllMeta());
      notifyListeners();
    }
  }

  function subscribe(fn) {
    listeners.add(fn);
    fn(cachedList);
    return () => listeners.delete(fn);
  }

  function getList() {
    return cachedList;
  }

  async function recordComparison(leftDoc, rightDoc, diffResult, viewPrefs) {
    if (!leftDoc || !rightDoc || !diffResult) return;

    const id = makeEntryId(leftDoc, rightDoc);
    const existing = cachedList.find((x) => x.id === id);
    const stats = diffResult.stats || {};

    const meta = {
      id,
      pinned: existing ? Boolean(existing.pinned) : false,
      updatedAt: Date.now(),
      leftName: leftDoc.fileName,
      rightName: rightDoc.fileName,
      leftPath: leftDoc.filePath || null,
      rightPath: rightDoc.filePath || null,
      kind: leftDoc.kind === rightDoc.kind ? leftDoc.kind : 'text',
      formatLabel: leftDoc.formatLabel || '文档',
      stats: {
        mod: stats.modifiedRows != null ? stats.modifiedRows : stats.modifiedBlocks || 0,
        ins: stats.addedRows != null ? stats.addedRows : stats.addedBlocks || 0,
        del: stats.removedRows != null ? stats.removedRows : stats.removedBlocks || 0,
        eq: stats.unchangedRows != null ? stats.unchangedRows : stats.unchangedBlocks || 0,
      },
      prefs: viewPrefs || {},
    };

    const snapshot = {
      leftDoc: stripDocForSnapshot(leftDoc),
      rightDoc: stripDocForSnapshot(rightDoc),
    };

    // Update in-memory list immediately for snappy UI
    const idx = cachedList.findIndex((x) => x.id === id);
    if (idx >= 0) cachedList[idx] = meta;
    else cachedList.unshift(meta);

    // Prune excess unpinned in memory
    const sorted = sortEntries(cachedList);
    let unpinned = 0;
    cachedList = sorted.filter((item) => {
      if (item.pinned) return true;
      unpinned++;
      return unpinned <= MAX_UNPINNED_ITEMS;
    });
    notifyListeners();

    if (hasNativeBridge()) {
      // Avoid sending huge (> 12 MB JSON) snapshot payloads over IPC if files are massive; paths still reload from disk!
      let snapPayload = snapshot;
      try {
        const approxSize = JSON.stringify(snapshot).length;
        if (approxSize > 12 * 1024 * 1024 && meta.leftPath && meta.rightPath) {
          snapPayload = null;
        }
      } catch (_) {
        snapPayload = null;
      }
      postNative({
        action: 'saveHistoryEntry',
        meta,
        snapshot: snapPayload,
      });
    } else {
      await idbSaveRecord(meta, snapshot);
    }
  }

  async function togglePin(id) {
    const target = cachedList.find((x) => x.id === id);
    if (!target) return;
    target.pinned = !target.pinned;
    notifyListeners();

    if (hasNativeBridge()) {
      postNative({ action: 'togglePinHistory', id, pinned: target.pinned });
    } else {
      try {
        const db = await openIdb();
        await new Promise((resolve) => {
          const tx = db.transaction(STORE_META, 'readwrite');
          tx.objectStore(STORE_META).put(target);
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
        });
      } catch (_) {}
    }
  }

  async function removeEntry(id) {
    cachedList = cachedList.filter((x) => x.id !== id);
    notifyListeners();
    if (hasNativeBridge()) {
      postNative({ action: 'deleteHistoryEntry', id });
    } else {
      await idbDeleteRecord(id);
    }
  }

  async function clearAll(keepPinned = true) {
    cachedList = keepPinned ? cachedList.filter((x) => x.pinned) : [];
    notifyListeners();
    if (hasNativeBridge()) {
      postNative({ action: 'clearHistory', keepPinned });
    } else {
      await idbClearAll(keepPinned);
    }
  }

  /**
   * Request opening a saved history record.
   * In Native App: asks Swift to reload live files from disk (or snapshot fallback if moved/pasted).
   * In Browser: loads parsed snapshot directly from IndexedDB.
   */
  async function loadEntryData(id) {
    const meta = cachedList.find((x) => x.id === id);
    if (!meta) throw new Error('未找到该历史记录');

    if (hasNativeBridge()) {
      postNative({
        action: 'openHistoryEntry',
        id: meta.id,
        leftPath: meta.leftPath,
        rightPath: meta.rightPath,
      });
      return { handledByNative: true, meta };
    }

    const snap = await idbGetSnapshot(id);
    if (!snap || !snap.leftDoc || !snap.rightDoc) {
      throw new Error('该历史记录的本地缓存数据已过期，请重新拖入文件');
    }
    return {
      handledByNative: false,
      meta,
      leftDoc: snap.leftDoc,
      rightDoc: snap.rightDoc,
    };
  }

  /**
   * Called by Swift native host when history list is loaded/updated on disk.
   */
  function receiveNativeHistoryList(list) {
    if (Array.isArray(list)) {
      cachedList = sortEntries(list);
      notifyListeners();
    }
  }

  global.HistoryStore = {
    init,
    subscribe,
    getList,
    recordComparison,
    togglePin,
    removeEntry,
    clearAll,
    loadEntryData,
    receiveNativeHistoryList,
  };
})(window);
