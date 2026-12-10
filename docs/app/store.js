/* Keeps the files of the terminal in this browser (IndexedDB), so they are
   still there on the next visit. Nothing is sent to a server. */

const DB = "ctf-terminal", STORE = "state", KEY = "files";

function open() {
    return new Promise((resolve, reject) => {
        let request;
        try { request = indexedDB.open(DB, 1); } catch (e) { reject(e); return; }
        request.onupgradeneeded = () => { request.result.createObjectStore(STORE); };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
        request.onblocked = () => reject(new Error("the browser keeps the storage closed"));
    });
}

function transact(mode, work) {
    return open().then((db) => new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, mode);
        const request = work(tx.objectStore(STORE));
        tx.oncomplete = () => { db.close(); resolve(request ? request.result : undefined); };
        tx.onerror = () => { db.close(); reject(tx.error); };
        tx.onabort = () => { db.close(); reject(tx.error || new Error("the browser refused to store the files")); };
    }));
}

export const loadFiles = () => transact("readonly", (store) => store.get(KEY));
export const saveFiles = (snapshot) => transact("readwrite", (store) => store.put(snapshot, KEY));
export const forgetFiles = () => transact("readwrite", (store) => store.delete(KEY));

export async function storageEstimate() {
    if (!navigator.storage || !navigator.storage.estimate) return null;
    return navigator.storage.estimate();
}
