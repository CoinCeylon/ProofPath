// Developer mode: erase everything ProofPath keeps on this phone, so it can be
// set up again from the start, the same as clearing the site's data in the
// browser. Only this phone changes: the coordinator keeps its records.
//
// Erased: the phone's signing key, PIN lock and handover copies (IndexedDB),
// and the saved account, links, collector passes and walkthrough log
// (localStorage). Kept: the language choice and the offline app shell.

const DATABASES = ['proofpath-device', 'proofpath-witness'];
const KEEP = new Set(['proofpath.language']);

function deleteDatabase(name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.deleteDatabase(name);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error ?? new Error(`Could not erase ${name}`));
    req.onblocked = () => reject(new Error('Close ProofPath in your other tabs, then try again.'));
  });
}

export async function resetThisPhone(): Promise<void> {
  if ('indexedDB' in globalThis) {
    const names = new Set(DATABASES);
    try {
      for (const db of (await indexedDB.databases?.()) ?? []) {
        if (db.name?.startsWith('proofpath')) names.add(db.name);
      }
    } catch {
      // Older browsers can't list databases: the known ones are enough.
    }
    for (const name of names) await deleteDatabase(name);
  }
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith('proofpath.') && !KEEP.has(key)) localStorage.removeItem(key);
  }
}
