// Runs on the Dygiko CRM. Publishes whoever is signed in so the Maps call
// tracker can attribute calls to the right person.
//
// Deliberately a content script rather than externally_connectable messaging:
// no extension ID to keep in sync, and it survives reloading unpacked (which
// changes the ID every time).
//
// The stored record carries a source and a timestamp. The tracker only accepts
// an identity written here — a name typed into the old prompt, or anything else
// that lands in storage, is ignored.

(() => {
  const KEY = "dygikoCaller";
  const SOURCE = "crm";

  // Reloading the extension orphans this script on any CRM tab already open:
  // chrome.storage goes undefined and every call throws. Nothing to recover
  // here — just stop quietly; the Maps side shows the "refresh" prompt.
  let dead = false;
  const alive = () => {
    try {
      return !dead && typeof chrome !== "undefined" && !!chrome.runtime && !!chrome.runtime.id;
    } catch {
      return false;
    }
  };

  function store(name, uid) {
    if (!alive()) { dead = true; return; }
    try {
    chrome.storage.local.get([KEY], (r) => {
      if (chrome.runtime.lastError) { dead = true; return; }
      const cur = r && r[KEY];
      // uid is compared too — the same person can't change, but a different
      // account signing in on this device must overwrite the stored identity.
      if (cur && cur.name === name && cur.uid === uid && cur.source === SOURCE) return;
      chrome.storage.local.set(
        { [KEY]: { name, uid, source: SOURCE, at: Date.now() } },
        () => console.log("[Dygiko] call tracker signed in as:", name)
      );
    });
    } catch { dead = true; }
  }

  function clear() {
    if (!alive()) { dead = true; return; }
    try {
      chrome.storage.local.get([KEY], (r) => {
        if (chrome.runtime.lastError) { dead = true; return; }
        if (!r || !r[KEY]) return;
        chrome.storage.local.remove(KEY, () =>
          console.log("[Dygiko] call tracker signed out")
        );
      });
    } catch { dead = true; }
  }

  let settled = false;
  function check() {
    const name = (document.documentElement.dataset.crmUser || "").trim();
    const uid = (document.documentElement.dataset.crmUid || "").trim();
    if (name) {
      settled = true;
      store(name, uid);
    } else if (settled) {
      // Was signed in on this page and now isn't — a sign-out.
      clear();
    }
  }

  check();
  new MutationObserver(check).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-crm-user"],
  });

  // Firebase resolves the session after load. If no user has appeared by then,
  // nobody is signed in — drop any stored identity so the tracker locks.
  setTimeout(() => {
    if (!document.documentElement.dataset.crmUser) clear();
  }, 6000);
})();
