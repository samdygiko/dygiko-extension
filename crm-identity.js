// Runs on the Dygiko CRM. Reads whoever is signed in and remembers them,
// so the Maps call tracker can stamp claims with the same name the CRM uses.
//
// Deliberately a content script rather than externally_connectable messaging:
// no extension ID to keep in sync, and it keeps working when the extension is
// reloaded unpacked (which changes the ID every time).

(() => {
  const KEY = "dygikoCaller";

  function publish() {
    const el = document.documentElement;
    const name = (el.dataset.crmUser || "").trim();
    if (!name) return;
    chrome.storage.local.get([KEY], (r) => {
      if (r && r[KEY] === name) return; // unchanged
      chrome.storage.local.set({ [KEY]: name }, () => {
        console.log("[Dygiko] call tracker will sign claims as:", name);
      });
    });
  }

  // The CRM sets the attribute after Firebase resolves the session, which is
  // well after DOMContentLoaded — so watch for it rather than reading once.
  publish();
  new MutationObserver(publish).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-crm-user"],
  });

  // Signed out — drop the stored identity so a shared machine doesn't keep
  // claiming leads as the previous user.
  window.addEventListener("beforeunload", () => {
    if (!document.documentElement.dataset.crmUser) chrome.storage.local.remove(KEY);
  });
})();
