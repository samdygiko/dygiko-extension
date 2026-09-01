// Service worker — talks to the Kojo CRM API on the content script's behalf.
// MV3 blocks cross-origin fetches from content scripts; the worker has
// cross-origin access for hosts in host_permissions. No tab is ever opened.
// (The email-outreach handlers were removed in v2 — this is a call tracker.)
// Originally: performs the lead POST to the CRM API. Runs here (not in
// the content script) because MV3 blocks cross-origin fetches from content
// scripts; the service worker has cross-origin access for hosts in
// host_permissions. No tab/window is ever opened.


/**
 * Open the Teams scheduling form, reusing an existing Teams tab.
 *
 * A new tab per booking meant a pile of Teams tabs by the end of a calling
 * session, each signed in and each holding a half-finished meeting. Reusing
 * the tab also means Teams is already loaded, so the form appears at once
 * instead of after a cold boot.
 */
// Teams free (personal accounts) runs on teams.live.com; work/school runs on
// teams.microsoft.com, and the deeplink redirects between them. Match both or
// the reuse check never finds the tab and every booking opens another one.
const TEAMS_HOSTS = ["https://teams.microsoft.com/*", "https://teams.live.com/*"];

async function openTeams(url) {
  const existing = await chrome.tabs.query({ url: TEAMS_HOSTS });
  if (existing.length) {
    const tab = existing[0];
    await chrome.tabs.update(tab.id, { url, active: true });
    if (tab.windowId != null) await chrome.windows.update(tab.windowId, { focused: true });
    return;
  }
  await chrome.tabs.create({ url, active: true });
}

// --- Shared call registry -------------------------------------------------
// Lives on the Kojo API for BOTH brands, so Kojo and Dygiko can see who each
// other has already rung. Keyed on the normalized phone number.
const CONTACTED_API = "https://www.kojobuilds.com/api/contacted";

async function getContacted(phones) {
  const qs = new URLSearchParams({ token: "kojo-ext-9f3b7c21" });
  if (phones && phones.length) qs.set("phones", phones.join(","));
  const res = await fetch(`${CONTACTED_API}?${qs.toString()}`);
  return res.json();
}

async function clearContacted(phone, by) {
  const res = await fetch(CONTACTED_API, {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token: "kojo-ext-9f3b7c21", phone, by }),
  });
  return res.json();
}

async function setContacted(payload) {
  const res = await fetch(CONTACTED_API, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token: "kojo-ext-9f3b7c21", ...payload }),
  });
  return res.json();
}

/** Post-call email, sent from Dygiko's Zoho account. */
async function sendPostCall(to, name, kind) {
  const res = await fetch("https://www.dygiko.com/api/send-postcall", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token: "dygiko-ext-7a2c5e91", to, name, kind }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Send failed");
  return data;
}

async function addLead(lead) {
  // Dygiko's own CRM — this used to post to kojobuilds.com, which quietly filed
  // every lead Sam captured into Kojo's CRM instead of his. The shared
  // contacted registry above stays on Kojo on purpose: that one IS cross-brand.
  const res = await fetch("https://www.dygiko.com/api/add-lead", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token: "dygiko-ext-7a2c5e91", ...lead }),
  });
  return res.json();
}



async function queueBatch(items) {
  const res = await fetch("https://www.kojobuilds.com/api/schedule-followup", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token: "kojo-ext-9f3b7c21", items }),
  });
  return res.json();
}

// Scrape a business website for emails — reads the homepage, then crawls its
// internal links (contact/about pages first) up to a cap, so it covers
// effectively the whole of a small-business site. De-obfuscates entity-encoded
// and "[at]/[dot]" style addresses and strips tags so emails split by markup
// are still caught. Runs in the worker for cross-origin access.
const EMAIL_RE = /[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/g;
const EMAIL_JUNK = /\.(png|jpe?g|gif|svg|webp|css|js|ico|woff2?)$|sentry|wixpress|\.wix\.com|example\.(com|org)|schema\.org|godaddy|cloudflare|w3\.org|googleapis|gstatic|\.png@|@2x|@3x/i;

function extractEmails(html, into) {
  const grab = (s) => { for (const m of s.matchAll(EMAIL_RE)) into.add(m[0].toLowerCase()); };
  for (const m of html.matchAll(/mailto:([^"'?>\s]+@[^"'?>\s]+)/gi)) {
    try { into.add(decodeURIComponent(m[1]).toLowerCase()); } catch { into.add(m[1].toLowerCase()); }
  }
  grab(html);
  const deob = html
    .replace(/&#0*64;|&#x0*40;|&commat;/gi, "@")
    .replace(/&#0*46;|&#x0*2e;|&period;/gi, ".")
    .replace(/&#8203;|&zwnj;|&nbsp;|&#160;/gi, "")
    .replace(/\s*[\[({]\s*at\s*[\])}]\s*/gi, "@")
    .replace(/\s*[\[({]\s*dot\s*[\])}]\s*/gi, ".")
    .replace(/\s+\bat\b\s+/gi, "@")
    .replace(/\s+\bdot\b\s+/gi, ".");
  grab(deob);
  grab(html.replace(/<[^>]+>/g, " "));
}

async function fetchText(u) {
  try {
    const ctrl = new AbortController();
    const to = setTimeout(() => ctrl.abort(), 8000);
    const res = await fetch(u, { redirect: "follow", signal: ctrl.signal });
    clearTimeout(to);
    if (!res.ok) return "";
    return await res.text();
  } catch { return ""; }
}

function internalLinks(html, siteUrl) {
  let origin = "";
  try { origin = new URL(siteUrl).origin; } catch { return []; }
  const seen = new Set();
  const scored = [];
  const re = /<a\b[^>]*href\s*=\s*["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(html))) {
    let abs;
    try { abs = new URL(m[1], siteUrl); } catch { continue; }
    if (abs.origin !== origin) continue;
    const clean = abs.origin + abs.pathname;
    if (seen.has(clean)) continue;
    if (/\.(pdf|jpe?g|png|gif|svg|webp|zip|mp4|mov|docx?|xlsx?)$/i.test(clean)) continue;
    seen.add(clean);
    const hay = (m[1] + " " + (m[2] || "").replace(/<[^>]+>/g, " ")).toLowerCase();
    const priority = /contact|about|team|enquir|inquir|get.?in.?touch|reach|quote|staff|people|book|hire/.test(hay) ? 0 : 1;
    scored.push({ url: clean, priority });
  }
  scored.sort((a, b) => a.priority - b.priority);
  return scored.map((s) => s.url);
}


// Reusable pop-out preview window. The extension window API reliably opens a
// small popup WINDOW (not a tab, regardless of Chrome's new-tab settings) and
// reuses ONE window so the search stays put.
let previewWinId = null, previewTabId = null;
async function previewSite(url) {
  if (previewWinId != null) {
    try {
      await chrome.windows.get(previewWinId);
      if (previewTabId != null) { try { await chrome.tabs.update(previewTabId, { url }); } catch { /* ignore */ } }
      await chrome.windows.update(previewWinId, { focused: true });
      return;
    } catch { previewWinId = null; previewTabId = null; }
  }
  const win = await chrome.windows.create({ url, type: "popup", width: 480, height: 820 });
  previewWinId = win.id;
  previewTabId = win.tabs && win.tabs[0] ? win.tabs[0].id : null;
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg && msg.type === "previewSite") {
    previewSite(msg.url)
      .then(() => sendResponse({ ok: true }))
      .catch((e) => sendResponse({ ok: false, error: String(e) }));
    return true;
  }
  if (msg && msg.type === "getContacted") {
    getContacted(msg.phones)
      .then((r) => sendResponse(r))
      .catch((e) => sendResponse({ error: String(e) }));
    return true;
  }
  if (msg && msg.type === "clearContacted") {
    clearContacted(msg.phone, msg.by)
      .then((r) => sendResponse(r))
      .catch((e) => sendResponse({ error: String(e) }));
    return true;
  }
  if (msg && msg.type === "setContacted") {
    setContacted(msg.payload)
      .then((r) => sendResponse(r))
      .catch((e) => sendResponse({ error: String(e) }));
    return true;
  }
  if (msg && msg.type === "addLead") {
    addLead(msg.lead)
      .then((r) => sendResponse({ ok: true, ...r }))
      .catch((e) => sendResponse({ ok: false, error: String(e) }));
    return true; // keep the channel open for async sendResponse
  }
  if (msg && msg.type === "sendPostCall") {
    sendPostCall(msg.to, msg.name, msg.kind)
      .then(() => sendResponse({ ok: true }))
      .catch((e) => sendResponse({ ok: false, error: String(e) }));
    return true;
  }
  if (msg && msg.type === "openTeams") {
    openTeams(msg.url)
      .then(() => sendResponse({ ok: true }))
      .catch((e) => sendResponse({ ok: false, error: String(e) }));
    return true;
  }
  if (msg && msg.type === "queueBatch") {
    queueBatch(msg.items)
      .then((r) => sendResponse(r))
      .catch((e) => sendResponse({ ok: false, error: String(e) }));
    return true;
  }
  return false;
});

chrome.runtime.onInstalled.addListener(() => {
  // Reserved for future context-menu items.
});
