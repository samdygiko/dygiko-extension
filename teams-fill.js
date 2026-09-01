// Fills the Teams "New meeting" form from a booking made in the call tracker.
//
// Teams' own deeplink parameters (subject/startTime/endTime/content) are
// silently ignored on the free plan — the form always opens blank at the next
// half hour. So the tracker stashes the booking in storage instead and this
// script types it in once the form appears.
//
// The fields are React-controlled, which means assigning .value does nothing:
// React tracks the last value it set and skips the change. Going through the
// native setter and dispatching a real input event is what makes it stick.

(() => {
  const KEY = "dygikoPendingMeeting";
  const MAX_AGE = 5 * 60 * 1000; // a stale booking must not fill a later form
  const DEADLINE = Date.now() + 60_000; // stop watching after a minute

  const alive = () => {
    try {
      return typeof chrome !== "undefined" && !!chrome.runtime && !!chrome.runtime.id;
    } catch {
      return false;
    }
  };

  /** Set a React-controlled input's value so the framework actually notices. */
  function setValue(el, value) {
    const proto = el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    if (setter) setter.call(el, value);
    else el.value = value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }

  // Teams renames things between builds, so try several handles. data-tid is
  // Teams' own test id and tends to outlive the visible label.
  const titleField = () =>
    document.querySelector('input[placeholder="Add title"]') ||
    document.querySelector('input[placeholder*="title" i]') ||
    document.querySelector('input[aria-label*="title" i]') ||
    document.querySelector('input[data-tid*="title" i]') ||
    document.querySelector('input[name*="title" i]');

  const bodyField = () =>
    document.querySelector('[contenteditable="true"][aria-label*="details" i]') ||
    document.querySelector('[contenteditable="true"][data-tid*="body" i]') ||
    document.querySelector('[role="textbox"][contenteditable="true"]');

  /**
   * Type into the rich-text details editor.
   *
   * execCommand("insertText") only works when there is a caret inside the
   * element — focus() alone leaves the selection wherever it was, so the text
   * went nowhere. Placing an explicit collapsed range first fixes it.
   */
  function insertInto(el, text) {
    el.focus();
    const range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(false);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    if (!document.execCommand("insertText", false, text)) {
      // Fall back for builds where execCommand is a no-op.
      el.textContent = text;
      el.dispatchEvent(new InputEvent("input", { bubbles: true, data: text }));
    }
  }

  function fill(meeting) {
    const title = titleField();
    if (!title || !title.isConnected) return false;
    // Never overwrite something already typed — the tab may have been left
    // open mid-edit.
    if (!title.value) {
      setValue(title, meeting.title);
      title.focus();
    }

    const body = bodyField();
    if (body && meeting.details && !body.textContent.trim()) {
      insertInto(body, meeting.details);
      // Put the cursor back on the title so the next thing typed is the title,
      // not the notes.
      title.focus();
    }
    return true;
  }

  function done() {
    try { chrome.storage.local.remove(KEY); } catch { /* orphaned */ }
  }

  function run(meeting) {
    if (fill(meeting)) { done(); return; }
    // The form mounts after the route settles, so wait for it rather than
    // firing once and missing.
    const obs = new MutationObserver(() => {
      if (fill(meeting)) { done(); obs.disconnect(); return; }
      if (Date.now() > DEADLINE) obs.disconnect();
    });
    obs.observe(document.body, { childList: true, subtree: true });
    setTimeout(() => obs.disconnect(), 60_000);
  }

  if (!alive()) return;
  try {
    chrome.storage.local.get([KEY], (r) => {
      if (chrome.runtime.lastError) return;
      const m = r && r[KEY];
      if (!m || !m.title || !m.at || Date.now() - m.at > MAX_AGE) return;
      // Cleared only once the form is actually filled, not on read: the
      // deeplink redirects between teams.microsoft.com and teams.live.com, and
      // consuming it on the first page left nothing for the page that finally
      // shows the form. The five-minute expiry stops it going stale.
      run(m);
    });
  } catch {
    /* orphaned — nothing to do */
  }
})();
