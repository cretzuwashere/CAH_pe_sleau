// What this browser remembers: the player, the last room, own cards (localStorage) and the shelf of imported packs (IndexedDB).
const q = new URLSearchParams(location.search);
export const isMock = q.has('mock');
const prefix = `mc.${isMock ? 'mock' : q.get('profile') || '1'}.`;

export function load(key, fallback = null) {
  try { const v = localStorage.getItem(prefix + key); return v === null ? fallback : JSON.parse(v); } catch { return fallback; }
}
export function save(key, value) {
  try { if (value === null) localStorage.removeItem(prefix + key); else localStorage.setItem(prefix + key, JSON.stringify(value)); return true; } catch { return false; }
}
// The tab remembers its room, so a refresh goes straight back in.
export const tabRoom = { get: () => { try { return sessionStorage.getItem(`${prefix}room`); } catch { return null; } }, set: v => { try { if (v) sessionStorage.setItem(`${prefix}room`, v); else sessionStorage.removeItem(`${prefix}room`); } catch { /* private mode */ } } };

let dbp = null;
const memory = new Map(); // used when IndexedDB is not available
function db() {
  dbp ||= new Promise(res => {
    try {
      const r = indexedDB.open('mea-culpa-shelf', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('packs', { keyPath: 'id' });
      r.onsuccess = () => res(r.result);
      r.onerror = r.onblocked = () => res(null);
    } catch { res(null); }
  });
  return dbp;
}
async function run(mode, fn) {
  const d = await db();
  if (!d) return undefined;
  return new Promise((res, rej) => { const tx = d.transaction('packs', mode), r = fn(tx.objectStore('packs')); tx.oncomplete = () => res(r.result); tx.onerror = tx.onabort = () => rej(tx.error); });
}
export async function shelfAll() { try { const v = await run('readonly', s => s.getAll()); return v ?? [...memory.values()]; } catch { return [...memory.values()]; } }
export async function shelfPut(pack) { memory.set(pack.id, pack); try { await run('readwrite', s => s.put({ ...pack, at: Date.now() })); } catch { /* full or blocked: kept in memory */ } }
export async function shelfRemove(id) { memory.delete(id); try { await run('readwrite', s => s.delete(id)); } catch { /* nothing to undo */ } }
