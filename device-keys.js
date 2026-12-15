/* ============================================================
   Device keys - the localStorage keys that belong to THIS device
   alone, not to the synced ledger: the sync settings, the privacy
   PIN credential and the biometric credential.

   One list, read by storage.js (which migrates old per-profile
   copies into these keys) and by settings.js (which reads and
   writes them). A key spelled by hand in each file can drift from
   the other, and then a stored value silently stops loading.
   ============================================================ */

export const DEVICE_KEYS = Object.freeze({
  sync: 'cents:syncSettings',
  privacy: 'cents:privacySettings',
  bio: 'cents:biometric',
});
