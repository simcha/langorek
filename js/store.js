import { normalizeState, defaultState } from './domain.js';

export const STORAGE_KEY = 'ivritcards.state.v1';
const DB_NAME = 'ivritcards-media';
const DB_VERSION = 1;
const STORE_NAME = 'blobs';

export function loadState(storage = globalThis.localStorage) {
  try {
    const raw = storage?.getItem(STORAGE_KEY);
    if (!raw) return normalizeState(defaultState());
    const state = normalizeState(JSON.parse(raw));
    state.createdAt = state.createdAt || Date.now();
    return state;
  } catch {
    return normalizeState(defaultState());
  }
}

export function saveState(state, storage = globalThis.localStorage) {
  try {
    state.updatedAt = Date.now();
    storage?.setItem(STORAGE_KEY, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

export function exportStateJson(state) {
  return JSON.stringify({ app: 'IvritCards', version: 1, exportedAt: new Date().toISOString(), state }, null, 2);
}

let dbPromise = null;

function openDb() {
  if (!globalThis.indexedDB) return Promise.reject(new Error('IndexedDB is not available'));
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('Could not open media database'));
    });
  }
  return dbPromise;
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('Media database transaction failed'));
    tx.onabort = () => reject(tx.error || new Error('Media database transaction aborted'));
  });
}

export async function putMediaBlob(id, blob) {
  const db = await openDb();
  const tx = db.transaction(STORE_NAME, 'readwrite');
  tx.objectStore(STORE_NAME).put(blob, id);
  await txDone(tx);
  return id;
}

export async function getMediaBlob(id) {
  const db = await openDb();
  const tx = db.transaction(STORE_NAME, 'readonly');
  const request = tx.objectStore(STORE_NAME).get(id);
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error || new Error('Could not read media'));
  });
}

export async function deleteMediaBlob(id) {
  const db = await openDb();
  const tx = db.transaction(STORE_NAME, 'readwrite');
  tx.objectStore(STORE_NAME).delete(id);
  await txDone(tx);
}

export async function clearMediaBlobs() {
  const db = await openDb();
  const tx = db.transaction(STORE_NAME, 'readwrite');
  tx.objectStore(STORE_NAME).clear();
  await txDone(tx);
}
