/**
 * Unfinished forms kept on this phone (IndexedDB), so a reload, a crash or a
 * dead network never loses what the DSR typed and photographed. Photos are
 * large data URLs, too big for localStorage, hence IndexedDB.
 *
 * Every call is safe: if the browser blocks storage, it just does nothing.
 */
const DB = 'dd-drafts'
const STORE = 'drafts'

function open() {
  return new Promise((resolve, reject) => {
    try {
      const req = window.indexedDB.open(DB, 1)
      req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE) }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    } catch (e) { reject(e) }
  })
}

async function run(mode, fn) {
  const db = await open()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode)
    const req = fn(tx.objectStore(STORE))
    tx.oncomplete = () => { resolve(req?.result); db.close() }
    tx.onerror = () => { reject(tx.error); db.close() }
    tx.onabort = () => { reject(tx.error); db.close() }
  })
}

export const saveDraft = (key, value) => run('readwrite', (s) => s.put({ ...value, saved_at: Date.now() }, key)).catch(() => {})
export const loadDraft = (key) => run('readonly', (s) => s.get(key)).catch(() => null)
export const clearDraft = (key) => run('readwrite', (s) => s.delete(key)).catch(() => {})
