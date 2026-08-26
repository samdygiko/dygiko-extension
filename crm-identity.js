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

  function store(name) {
    chrome.storage.local.get([KEY], (r) => {
      const cur = r && r[KEY];
      if (cur && cur.name === name && cur.source === SOURCE) return; // unchanged
      chrome.storage.local.set(
        { [KEY]: { name, source: SOURCE, at: Date.now() } },
        () => console.log("[Dygiko] call tracker signed in as:", name)
      );
    });
  }

  function clear() {
    chrome.storage.local.get([KEY], (r) => {
      if (!r || !r[KEY]) return;
      chrome.storage.local.remove(KEY, () =>
        console.log("[Dygiko] call tracker signed out")
      );
    });
  }

  let settled = false;
  function check() {
    const name = (document.documentElement.dataset.crmUser || "").trim();
    if (name) {
      settled = true;
      store(name);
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
