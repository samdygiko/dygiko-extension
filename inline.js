// Dygiko — inline "+ Add" buttons on Google search / Maps tiles.
// Auto-discovers every business tile on the page and injects a small button.
// Click → silently adds the lead to dygiko.com/crm in the background AND
// opens the dialler (tel:) to call the business right away. You can also call
// any lead later from the CRM (every phone number is a click-to-call link).

(() => {
  if (window.__kojoInjected) return;
  window.__kojoInjected = true;

  const PHONE_RE = /\b(?:\+?44\s?|0)(?:7\d{3}|1\d{2,3}|2\d|3\d{2,3}|800|808)[\s-]?\d{3,4}[\s-]?\d{3,4}\b/;
  const POSTCODE_RE = /[A-Z]{1,2}\d[A-Z\d]?\s?\d[A-Z]{2}/;

  const cleanText = (s) => (s || "").replace(/\s+/g, " ").trim();

  // Normalise phone to digits only, dropping leading 44 / 0. Mirrors the
  // CRM-side normaliser so the two stay in agreement.
  function normalizePhone(raw) {
    const digits = (raw || "").replace(/\D/g, "");
    if (!digits) return "";
    if (digits.startsWith("44")) return digits.slice(2);
    if (digits.startsWith("0")) return digits.slice(1);
    return digits;
  }

  // chrome.storage-backed set of phones the user has already sent from this
  // browser. Pre-loaded once and updated on every send.
  const sentPhones = new Set();
  function loadSentPhones() {
    return new Promise((resolve) => {
      try {
        chrome.storage.local.get(["dygikoSentPhones"], (res) => {
          const arr = (res && res.dygikoSentPhones) || [];
          for (const p of arr) sentPhones.add(p);
          resolve();
        });
      } catch {
        resolve();
      }
    });
  }
  function persistSent() {
    try {
      chrome.storage.local.set({ dygikoSentPhones: Array.from(sentPhones).slice(-500) });
    } catch {}
  }
  function markSent(phone) {
    const k = normalizePhone(phone);
    if (!k) return;
    sentPhones.add(k);
    persistSent();
  }
  function unmarkSent(phone) {
    const k = normalizePhone(phone);
    if (!k) return;
    sentPhones.delete(k);
    persistSent();
  }
  function isSent(phone) {
    return sentPhones.has(normalizePhone(phone));
  }

  // Separate tracker for businesses YOU'VE EMAILED (drives the "Added" chip).
  // Kept apart from the old add-to-CRM sentPhones so historical adds don't flag.
  const emailedPhones = new Set();
  function loadEmailed() {
    return new Promise((resolve) => {
      try {
        chrome.storage.local.get(["dygikoEmailedPhones"], (res) => {
          for (const p of (res && res.dygikoEmailedPhones) || []) emailedPhones.add(p);
          resolve();
        });
      } catch { resolve(); }
    });
  }
  function markEmailed(phone) {
    const k = normalizePhone(phone);
    if (!k) return;
    emailedPhones.add(k);
    try { chrome.storage.local.set({ dygikoEmailedPhones: Array.from(emailedPhones).slice(-5000) }); } catch {}
  }
  function isEmailed(phone) {
    return emailedPhones.has(normalizePhone(phone));
  }

  function findTiles() {
    // Strategy: every business tile contains a phone number. Walk text nodes,
    // find phones, then climb up to the smallest sensible "tile" container.
    const tiles = [];
    const seen = new Set();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (PHONE_RE.test(n.nodeValue) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT),
    });
    let node;
    while ((node = walker.nextNode())) {
      const tile = findTileAncestor(node);
      if (!tile || seen.has(tile)) continue;
      seen.add(tile);
      tiles.push({ tile, phoneTextNode: node });
    }
    // Also pick up cards that expose a website link but NO phone (some listings
    // hide the number). Any external (non-Google) anchor inside a valid tile.
    for (const a of document.querySelectorAll('a[href^="http"]')) {
      const href = a.getAttribute("href") || "";
      if (/google\.[a-z.]+|gstatic|googleusercontent|schema\.org|youtube\.com|ggpht|\.google\b/i.test(href)) continue;
      const tile = findTileAncestor(a);
      if (!tile || seen.has(tile)) continue;
      seen.add(tile);
      tiles.push({ tile, phoneTextNode: null });
    }
    return tiles;
  }

  // The single-business detail panel (the big "place" view you get after
  // clicking one result) is NOT a list-result tile and must be skipped.
  // It is distinguished from repeated list rows by:
  //   - a large H1-level title (role="heading" aria-level="1", or a <h1>);
  //   - the Overview / Reviews / Photos tab strip (role="tablist" / tabs);
  //   - the Directions / Save / Share / Call action row.
  // List results, by contrast, are repeated feed items (role="article" inside
  // a role="feed") with smaller h3/heading titles and no tab strip.
  function isPlaceDetail(el) {
    if (!el) return false;
    // Large primary title => detail header, not a list row.
    if (el.querySelector('[role="heading"][aria-level="1"], h1')) return true;
    // Overview / Reviews / Photos tab strip is unique to the detail panel.
    if (el.querySelector('[role="tablist"]')) return true;
    const tabbed = el.querySelectorAll('[role="tab"], button[aria-label]');
    for (const t of tabbed) {
      const label = cleanText(t.getAttribute("aria-label") || t.innerText);
      if (/^(overview|reviews|photos|about)$/i.test(label)) return true;
      if (/^(directions|save|share|call|website)$/i.test(label)) return true;
    }
    return false;
  }

  function findTileAncestor(textNode) {
    let cur = textNode.parentElement;
    let candidate = null;
    while (cur && cur !== document.body) {
      const rect = cur.getBoundingClientRect();
      // Reasonable tile size — wide enough to be a card, not too tall (avoid wrapping whole page).
      if (rect.width >= 200 && rect.width <= 1000 && rect.height >= 80 && rect.height <= 600) {
        const heading = cur.querySelector('[role="heading"], h3, h2, h1, [role="link"][aria-level]');
        if (heading && cleanText(heading.innerText).length > 0) {
          candidate = cur;
          // Prefer the smallest qualifying ancestor — keep climbing in case parent is also a tile.
          // But stop if we'd swallow multiple headings.
          const headingsInParent = cur.parentElement?.querySelectorAll('[role="heading"], h3, h2, h1') || [];
          if (headingsInParent.length > 1) break;
        }
      }
      cur = cur.parentElement;
    }
    // Guard: reject the single-business detail panel/header. We only want the
    // repeated list-result rows, never the big place-detail view.
    if (candidate && isPlaceDetail(candidate)) return null;
    return candidate;
  }

  const DAY_KEYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

  // Parse a 12h clock time ("10 am", "4 pm", "9:30 am") to 24h "HH:MM". Null if
  // it doesn't look like a time.
  function parseTime12(s) {
    const m = (s || "").match(/(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m/i);
    if (!m) return null;
    let h = parseInt(m[1], 10);
    const min = m[2] ? parseInt(m[2], 10) : 0;
    const pm = m[3].toLowerCase() === "p";
    if (h === 12) h = pm ? 12 : 0;
    else if (pm) h += 12;
    return String(h).padStart(2, "0") + ":" + String(min).padStart(2, "0");
  }

  // Build a weekly-hours object holding TODAY's open–close range from the tile.
  // Google list tiles only expose today's hours (e.g. "10 am–4 pm"), so we file
  // that under today's weekday key; the CRM then recomputes open/closed live
  // against the current time, keeping call-backs accurate. Other days are left
  // unknown (the CRM treats unknown as "open", never wrongly "closed").
  //   - "Open 24 hours"          → 00:00–23:59
  //   - "10 am–4 pm" / "to"      → that range
  //   - "Closed" with no range   → empty (closed today)
  //   - anything else            → null (fall back to the hoursStatus snapshot)
  function parseTodayHours(tileText) {
    const todayKey = DAY_KEYS[new Date().getDay()];
    const txt = tileText || "";
    // Ranges stored as "HH:MM-HH:MM" strings (Firestore rejects nested arrays).
    if (/open\s*24\s*hours/i.test(txt)) return { [todayKey]: ["00:00-23:59"] };
    const range = txt.match(
      /(\d{1,2}(?::\d{2})?\s*[ap]\.?m)\s*(?:[–\-—]|to)\s*(\d{1,2}(?::\d{2})?\s*[ap]\.?m)/i
    );
    if (range) {
      const open = parseTime12(range[1]);
      const close = parseTime12(range[2]);
      if (open && close) return { [todayKey]: [open + "-" + close] };
    }
    if (/(temporarily closed|permanently closed|closed)/i.test(txt)) {
      return { [todayKey]: [] };
    }
    return null;
  }

  function extractTileData(tile, phoneTextNode) {
    const phone = phoneTextNode ? (phoneTextNode.nodeValue.match(PHONE_RE) || [""])[0].trim() : "";
    const heading = tile.querySelector('[role="heading"], h3, h2, h1, [role="link"][aria-level]');
    const name = cleanText(heading && heading.innerText);
    const text = tile.innerText || "";
    // Category: the segment right after the rating / "No reviews", e.g.
    //   "4.9 (9) · Construction Company"  →  "Construction Company"
    //   "No reviews · Electrician"        →  "Electrician"
    let category = "";
    const catMatch = text.match(/(?:\([\d,]+\)|No reviews)\s*[·•⋅]\s*([A-Za-z][^\n·•⋅]{0,48})/);
    if (catMatch) category = cleanText(catMatch[1]);
    if (!category) {
      // Fallback: a short line that reads like a business type.
      const catLine = text.split("\n").map(cleanText).find((l) => /shop|salon|restaurant|barber|cafe|café|pub|bar|hotel|garage|hairdresser|store|service|electrician|plumber|engineer|builder|roofer|contractor|company|installation/i.test(l) && l.length < 60);
      if (catLine) category = catLine;
    }
    // Address: the line containing a UK postcode, or the line before the phone.
    let address = "";
    const lines = text.split("\n").map(cleanText).filter(Boolean);
    const addrLine = lines.find((l) => POSTCODE_RE.test(l));
    if (addrLine) {
      address = addrLine.replace(/^[•·\s]+/, "").trim();
    } else {
      const phoneLineIdx = lines.findIndex((l) => PHONE_RE.test(l));
      if (phoneLineIdx > 0) address = lines[phoneLineIdx - 1];
    }
    // Maps URL: anchor inside the tile that points at /maps/place/.
    let googleMapsUrl = "";
    const mapAnchor = tile.querySelector('a[href*="/maps/place/"], a[href*="google.com/maps"]');
    if (mapAnchor) googleMapsUrl = mapAnchor.href;
    if (!googleMapsUrl && /\/maps/.test(location.href)) googleMapsUrl = location.href;
    // Opening-hours snapshot. List tiles do NOT carry the full weekly table —
    // only a visible status line like "Open ⋅ Closes 7 pm" or "Closed ⋅ Opens
    // 9 am". We capture that as a best-effort; the CRM uses it when no weekly
    // hours are present. (Weekly hours are only scraped from the place-detail
    // view via scraper.js + the popup.)
    // Google often packs the status into a longer line alongside the phone,
    // e.g. "Open ⋅ Closes 7 pm ⋅ 020 8960 3642" — so we extract the status
    // snippet out of the whole tile text rather than requiring its own line.
    let hoursStatus = "";
    const tileText = lines.join(" ⋅ ");
    const statusMatch = tileText.match(
      /(Temporarily closed|Closed|Open 24 hours|Open|Opens soon|Closes soon)\s*(?:[·•⋅\-–]\s*(?:Closes|Opens)\s+[\d:.\sapm]+)?/i
    );
    if (statusMatch) hoursStatus = statusMatch[0].replace(/\s+/g, " ").trim();
    // Structured today's hours so the CRM can recompute open/closed live.
    const hours = parseTodayHours(tileText);
    // The business's own website (the tile's "Website" action). Empty = no site
    // listed → a prime prospect (they need one!).
    let website = "";
    const webA = [...tile.querySelectorAll("a")].find((a) => {
      const t = (a.textContent || "").trim().toLowerCase();
      const al = (a.getAttribute("aria-label") || "").toLowerCase();
      return t === "website" || /\bwebsite\b|visit site/.test(al);
    });
    if (webA && webA.href) {
      website = webA.href;
      try {
        const u = new URL(website);
        // Unwrap Google's /url?q= redirect to the real site.
        if (u.pathname === "/url") {
          const q = u.searchParams.get("q") || u.searchParams.get("url");
          if (q) website = q;
        }
      } catch { /* leave as-is */ }
    }
    return { name, phone, address, category, googleMapsUrl, hoursStatus, hours, website };
  }

  // Target trade word (set in the popup, stored in chrome.storage.sync) used
  // in the text + email templates. Defaults to "electricians".
  let currentTrade = "electricians";
  try {
    chrome.storage.sync.get("dygikoTrade", (r) => { if (r && r.dygikoTrade) currentTrade = r.dygikoTrade; });
    chrome.storage.onChanged.addListener((c, area) => {
      if (area === "sync" && c.dygikoTrade) currentTrade = c.dygikoTrade.newValue || "electricians";
    });
  } catch { /* storage unavailable */ }

  function followupTemplate(trade) {
    return `Hi, hope you're well — I'm Sam, I build systems for ${trade} to manage all their admin and tech in one place. Here's my website so you can see pricing: https://dygiko.com

Here are some demo systems so you can have an idea of what it might look like:
https://voltix-crm.vercel.app
https://marsden-crm.vercel.app
https://brightwater-crm.vercel.app

If managing all your admin, clients and data is becoming a headache, here's the link to get started: https://dygiko.com/checkout?pkg=crm`;
  }

  // Turn a Google business category into a natural plural phrase for the pitch.
  //  "Electrician" -> "electricians", "Gas engineer" -> "gas engineers",
  //  "Electrical installation service" -> "electrical installation service companies",
  //  "Construction Company" -> "construction companies".
  function tradePhrase(raw) {
    let c = (raw || "").trim().toLowerCase();
    if (!c) return "";
    // Explicit business-type endings → "... companies".
    if (/company$/.test(c)) return c.replace(/company$/, "companies");
    if (/companies$/.test(c)) return c;
    if (/services?$/.test(c)) return c.replace(/services?$/, "service") + " companies";
    if (/contractors?$/.test(c)) return c.replace(/contractors?$/, "contractors");
    const last = c.split(/\s+/).pop() || c;
    // Person job title (electrician, plumber, engineer, decorator, locksmith…) → pluralise.
    if (/(er|or|ian|ist|smith|eer|wright)$/.test(last)) {
      return /(s|x|z|ch|sh)$/.test(c) ? c : c + "s";
    }
    if (/man$/.test(last)) return c.replace(/man$/, "men");   // handyman → handymen
    if (/s$/.test(c)) return c;                                // already plural
    // Activity / service noun (maintenance, plumbing, heating, roofing…) → "... companies".
    return c + " companies";
  }

  // Per-business trade phrase: use the tile's category, else fall back to the
  // trade set in the popup.
  function tradeFor(data) {
    return tradePhrase(data && data.category) || currentTrade;
  }

  // "✉ Text" button — opens Messages to this business with the template
  // pre-filled (one tap to send). Works when Mac Messages has iPhone text
  // forwarding on; on iPhone it opens Messages directly.
  function buildTextButton(data) {
    const b = document.createElement("button");
    b.className = "kojo-add-btn kojo-text-btn";
    b.type = "button";
    b.title = "Text this business your template (opens Messages)";
    b.innerHTML = '<span class="kojo-label">✉ Text</span>';
    b.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const sub = normalizePhone(data.phone);
      if (!sub) { showToast("No number to text"); return; }
      window.location.href = `sms:+44${sub}&body=${encodeURIComponent(followupTemplate(tradeFor(data)))}`;
      showToast("Opening Messages…");
    });
    return b;
  }

  // "✉ Email" button — asks for the prospect's email, then queues the template
  // to be sent at 7am (via the background worker → schedule API → 7am cron).
  // Show a persistent "✓ Added" chip next to the Email button once queued.
  function ensureAddedChip(host) {
    if (!host || host.querySelector(".kojo-added-chip")) return;
    const chip = document.createElement("span");
    chip.className = "kojo-added-chip";
    chip.textContent = "✓ Added";
    const emailBtn = host.querySelector(".kojo-email-btn");
    if (emailBtn) host.insertBefore(chip, emailBtn.nextSibling);
    else host.appendChild(chip);
  }

  // In-tab site preview — a small panel inside the current tab (reused each
  // click). Shows a live SCREENSHOT (WordPress mShots) so it renders even for
  // sites that block live embedding. mShots serves a placeholder first, so we
  // refresh a few times to catch the finished shot.
  function openSitePreview(url, domain) {
    let panel = document.getElementById("kojo-site-preview");
    if (!panel) {
      panel = document.createElement("div");
      panel.id = "kojo-site-preview";
      const head = document.createElement("div");
      head.className = "kojo-prev-head";
      const dom = document.createElement("span");
      dom.className = "kojo-prev-domain";
      const open = document.createElement("a");
      open.className = "kojo-prev-open";
      open.target = "_blank";
      open.rel = "noopener noreferrer";
      open.textContent = "Open ↗";
      const close = document.createElement("button");
      close.className = "kojo-prev-close";
      close.type = "button";
      close.textContent = "✕";
      close.title = "Close";
      close.addEventListener("click", () => { panel.style.display = "none"; clearInterval(panel._t); });
      head.appendChild(dom);
      head.appendChild(open);
      head.appendChild(close);
      const body = document.createElement("div");
      body.className = "kojo-prev-body";
      const img = document.createElement("img");
      img.className = "kojo-prev-img";
      img.alt = "";
      body.appendChild(img);
      panel.appendChild(head);
      panel.appendChild(body);
      document.documentElement.appendChild(panel);
    }
    panel.style.display = "flex";
    panel.querySelector(".kojo-prev-domain").textContent = domain;
    panel.querySelector(".kojo-prev-open").href = url;
    const img = panel.querySelector(".kojo-prev-img");
    const shot = (n) => "https://s.wordpress.com/mshots/v1/" + encodeURIComponent(url) + "?w=900&_=" + n;
    let tries = 0;
    img.src = shot(0);
    clearInterval(panel._t);
    panel._t = setInterval(() => { tries++; img.src = shot(tries); if (tries >= 5) clearInterval(panel._t); }, 2500);
  }

  // Queue the outreach template to `email` for this business (7am send).
  function queueOutreach(data, email, done) {
    try {
      chrome.runtime.sendMessage({ type: "queueBatch", items: [{ email, trade: tradeFor(data) }] }, (resp) => {
        if (resp && resp.ok) {
          const already = resp.queued === 0 && resp.skipped > 0;
          showToast(already ? "Already queued — " + email : "✓ Queued for 7am — " + email);
          const stamp = new Date().toLocaleDateString("en-GB", { day: "numeric", month: "short" });
          sendToCrm({ ...data, email, notes: "Queued 7am " + stamp });
          markEmailed(data.phone);
          done && done(true, already);
        } else {
          showToast((resp && resp.error) || "Schedule failed");
          done && done(false);
        }
      });
    } catch { showToast("Schedule failed"); done && done(false); }
  }

  // "🔍 Find email" — asks the worker to scrape this business's site, then
  // shows the found addresses as one-click "queue" chips (+ a copy button).
  function buildFindButton(data, host) {
    const b = document.createElement("button");
    b.className = "kojo-add-btn kojo-find-btn";
    b.type = "button";
    b.title = "Find email addresses on this business's website";
    b.innerHTML = '<span class="kojo-label">🔍 Find email</span>';
    const setLabel = (t) => { const l = b.querySelector(".kojo-label"); if (l) l.textContent = t; };
    b.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      setLabel("Searching…");
      try {
        chrome.runtime.sendMessage({ type: "findEmails", site: data.website }, (resp) => {
          setLabel("🔍 Find email");
          if (!resp || !resp.ok) { showToast("Couldn't read that site"); return; }
          if (!resp.emails || !resp.emails.length) { showToast("No email found on the site"); return; }
          renderEmailChips(host, data, resp.emails);
        });
      } catch { setLabel("🔍 Find email"); showToast("Couldn't read that site"); }
    });
    return b;
  }

  function renderEmailChips(host, data, emails) {
    const old = host.querySelector(".kojo-emails");
    if (old) old.remove();
    const wrap = document.createElement("div");
    wrap.className = "kojo-emails";
    for (const em of emails) {
      const chip = document.createElement("span");
      chip.className = "kojo-email-chip";
      const txt = document.createElement("span");
      txt.className = "kojo-email-text";
      txt.textContent = em;
      txt.title = "Click to queue outreach to " + em;
      txt.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        txt.textContent = "Queuing…";
        queueOutreach(data, em, (ok, already) => {
          txt.textContent = ok ? (already ? "✓ Queued" : "✓ Queued") : em;
          if (ok) ensureAddedChip(host);
        });
      });
      const copy = document.createElement("button");
      copy.className = "kojo-email-copy";
      copy.type = "button";
      copy.textContent = "📋";
      copy.title = "Copy " + em;
      copy.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        try { navigator.clipboard.writeText(em); } catch {}
        showToast("Copied " + em);
        copy.textContent = "✓";
        setTimeout(() => (copy.textContent = "📋"), 1200);
      });
      chip.appendChild(txt);
      chip.appendChild(copy);
      wrap.appendChild(chip);
    }
    host.appendChild(wrap);
  }

  function buildEmailButton(data) {
    const b = document.createElement("button");
    b.className = "kojo-add-btn kojo-email-btn";
    b.type = "button";
    b.title = "Email this business your template";
    b.innerHTML = '<span class="kojo-label">✉ Email</span>';
    const setLabel = (t) => { const l = b.querySelector(".kojo-label"); if (l) l.textContent = t; };
    b.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const email = (window.prompt("Prospect's email address:") || "").trim();
      if (!email) return;
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { showToast("Invalid email"); return; }
      setLabel("Scheduling…");
      showToast("Scheduling…");
      try {
        chrome.runtime.sendMessage({ type: "queueBatch", items: [{ email, trade: tradeFor(data) }] }, (resp) => {
          if (resp && resp.ok) {
            const already = resp.queued === 0 && resp.skipped > 0;
            showToast(already ? "Already queued" : "✓ Queued for 7am — " + email);
            setLabel(already ? "✓ Queued" : "✓ Queued 7am");
            // Only log to CRM Leads once the email is queued.
            const stamp = new Date().toLocaleDateString("en-GB", { day: "numeric", month: "short" });
            sendToCrm({ ...data, email, notes: "Queued 7am " + stamp });
            // Persist + show a separate "Added" chip next to the button.
            markEmailed(data.phone);
            ensureAddedChip(b.parentElement);
            // Reset so you can queue another email on this business.
            setTimeout(() => setLabel("✉ Email"), 2000);
          } else {
            setLabel("✉ Email");
            showToast((resp && resp.error) || "Schedule failed");
          }
        });
      } catch { setLabel("✉ Email"); showToast("Schedule failed"); }
    });
    return b;
  }

  function buildButton(data) {
    const btn = document.createElement("button");
    btn.className = "kojo-add-btn";
    btn.type = "button";
    btn.title = "Add to Dygiko CRM";
    btn.innerHTML = '<span class="kojo-k">K</span><span class="kojo-label">+ Add</span>';
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (btn.dataset.kojoState === "sent") {
        // Already added → un-add. Removes from the persisted set and resets
        // the pill back to the blue "+ Add" state so it can be re-added.
        unmarkSent(data.phone);
        paintUnsent(btn);
        return;
      }
      // Save the lead to the CRM in the background AND open Messages with the
      // template pre-filled, ready to send.
      sendToCrm(data);
      markSent(data.phone);
      paintSent(btn, "Added");
      showToast("Added ✓ — opening text…");
      const sub = normalizePhone(data.phone);
      if (sub) window.location.href = `sms:+44${sub}&body=${encodeURIComponent(followupTemplate(tradeFor(data)))}`;
    });
    return btn;
  }

  function paintSent(btn, label) {
    btn.classList.add("kojo-sent");
    btn.dataset.kojoState = "sent";
    // Keep it clickable so the user can un-add; not disabled.
    btn.disabled = false;
    btn.title = "Click to remove from Dygiko CRM";
    const lbl = btn.querySelector(".kojo-label");
    if (lbl) lbl.textContent = label || "Added";
  }

  function paintUnsent(btn) {
    btn.classList.remove("kojo-sent");
    btn.dataset.kojoState = "";
    btn.disabled = false;
    btn.title = "Add to Dygiko CRM";
    const lbl = btn.querySelector(".kojo-label");
    if (lbl) lbl.textContent = "+ Add";
  }

  // Silently add the lead. The actual POST runs in the background service
  // worker (content-script fetches are blocked by CORS in MV3); we just hand
  // it the data. No tab/window opened.
  function sendToCrm(data) {
    try {
      chrome.runtime.sendMessage({
        type: "addLead",
        lead: {
          businessName: data.name || "",
          phone: data.phone || "",
          contactName: data.contactName || "",
          address: data.address || "",
          category: data.category || "",
          googleMapsUrl: data.googleMapsUrl || "",
          hoursStatus: data.hoursStatus || "",
          hours: data.hours || null,
          email: data.email || "",
          notes: data.notes || "",
        },
      });
    } catch { /* service worker asleep — Chrome wakes it for the message */ }
  }

  // Tiny on-page confirmation toast.
  function showToast(text) {
    const t = document.createElement("div");
    t.textContent = text;
    t.style.cssText =
      "position:fixed;bottom:24px;left:50%;transform:translateX(-50%);z-index:2147483647;" +
      "background:#2563eb;color:#fff;font:600 13px -apple-system,sans-serif;padding:10px 16px;" +
      "border-radius:8px;box-shadow:0 8px 24px rgba(0,0,0,0.25);";
    document.body.appendChild(t);
    setTimeout(() => t.remove(), 3500);
  }

  function injectInto(tile, phoneTextNode) {
    if (tile.dataset.kojoInjected === "1") return;
    // Belt-and-braces: never inject onto the single-business detail header.
    if (isPlaceDetail(tile)) return;
    tile.dataset.kojoInjected = "1";
    const data = extractTileData(tile, phoneTextNode);
    if (!data.phone && !data.website) return;

    const host = document.createElement("div");
    host.className = "kojo-actions";
    host.appendChild(buildEmailButton(data));

    // Website chip: shows the site link in brackets (click/hover to preview), or
    // a green "no website" flag — those are your best prospects.
    if (data.website) {
      let domain = data.website;
      try { domain = new URL(data.website).hostname.replace(/^www\./, ""); } catch { /* keep raw */ }
      const link = document.createElement("a");
      link.className = "kojo-web";
      link.href = data.website;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = "(" + domain + ")";
      link.title = "Click to open " + data.website;
      // Click → small reusable pop-out window (named window = reuses one; your
      // search stays put). Cmd/Ctrl-click → full new tab.
      link.addEventListener("click", (e) => {
        e.stopPropagation();
        if (e.metaKey || e.ctrlKey) return;
        e.preventDefault();
        const W = 480, H = 760;
        const left = Math.max(0, (window.screen.availWidth || 1280) - W - 40);
        const w = window.open(data.website, "kojoPreview", `width=${W},height=${H},left=${left},top=80`);
        if (!w) window.open(data.website, "_blank"); // popup blocked → new tab
      });
      host.appendChild(link);
      // 🔍 Find email — scrape the site for addresses → one-click queue chips.
      host.appendChild(buildFindButton(data, host));
    }

    // Already emailed before → show the "Added" chip straight away.
    if (isEmailed(data.phone)) ensureAddedChip(host);

    // Make sure the tile can host an absolutely-positioned overlay.
    const style = window.getComputedStyle(tile);
    if (style.position === "static") tile.style.position = "relative";
    tile.appendChild(host);
  }

  function scan() {
    if (!document.body) return;
    const tiles = findTiles();
    for (const { tile, phoneTextNode } of tiles) injectInto(tile, phoneTextNode);
  }

  // Inject styles once.
  function injectStyles() {
    if (document.getElementById("kojo-style")) return;
    const css = `
      .kojo-actions {
        position: absolute;
        top: 8px;
        right: 8px;
        z-index: 2147483646;
        display: flex;
        flex-direction: column;
        align-items: flex-end;
        gap: 4px;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
        pointer-events: auto;
      }
      .kojo-web {
        font-size: 10px;
        font-weight: 600;
        padding: 2px 7px;
        border-radius: 6px;
        max-width: 190px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        background: rgba(10,10,10,0.72);
        color: #fff;
        text-decoration: none;
      }
      a.kojo-web, a.kojo-web:link, a.kojo-web:visited { color: #fff; }
      a.kojo-web:hover { background: #2563eb; color: #fff; }
      .kojo-noweb { background: #16a34a; color: #fff; }
      .kojo-find-btn { background: #a855f7 !important; color: #fff !important; }
      .kojo-emails { display: flex; flex-direction: column; gap: 4px; margin-top: 4px; width: 100%; align-items: flex-end; }
      .kojo-email-chip {
        display: inline-flex; align-items: center; gap: 6px;
        background: #16a34a; color: #fff; border-radius: 6px;
        padding: 3px 6px; font-size: 11px; font-weight: 600; max-width: 240px;
      }
      .kojo-email-text { cursor: pointer; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .kojo-email-copy { all: unset; cursor: pointer; font-size: 11px; padding: 0 2px; }
      .kojo-add-btn {
        all: unset;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        gap: 5px;
        padding: 5px 10px 5px 6px;
        background: #3b82f6;
        color: #080808;
        font-size: 11px;
        font-weight: 700;
        letter-spacing: 0.01em;
        border-radius: 999px;
        line-height: 1;
        box-shadow: 0 1px 4px rgba(0,0,0,0.25);
        transition: transform 0.1s ease, opacity 0.1s ease, background 0.1s ease;
        white-space: nowrap;
      }
      .kojo-add-btn:hover { transform: translateY(-1px); }
      .kojo-text-btn { background: #0d9488 !important; color: #ffffff !important; padding: 5px 11px !important; }
      .kojo-text-btn:hover { background: #0f766e !important; }
      .kojo-email-btn { background: #7c3aed !important; color: #ffffff !important; padding: 5px 11px !important; }
      .kojo-email-btn:hover { background: #6d28d9 !important; }
      .kojo-added-chip {
        display: inline-flex; align-items: center;
        padding: 4px 10px; border-radius: 999px;
        background: #16a34a; color: #fff;
        font-size: 11px; font-weight: 700; white-space: nowrap;
      }
      .kojo-add-btn .kojo-k {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 14px;
        height: 14px;
        background: #0a0a0a;
        color: #3b82f6;
        border-radius: 3px;
        font-size: 10px;
        font-weight: 800;
      }
      .kojo-add-btn.kojo-sent {
        background: #4ade80 !important;
        color: #0a0a0a !important;
        cursor: pointer;
      }
      .kojo-add-btn.kojo-sent .kojo-k { background: #0a0a0a; color: #4ade80; }
      /* On hover, the green "Added" pill turns red and reads "✕ Remove" to
         signal that clicking will un-add the business. */
      .kojo-add-btn.kojo-sent:hover {
        background: #f87171 !important;
      }
      .kojo-add-btn.kojo-sent:hover .kojo-k { background: #0a0a0a; color: #f87171; }
      .kojo-add-btn.kojo-sent .kojo-label { position: relative; }
      .kojo-add-btn.kojo-sent:hover .kojo-label { color: transparent; }
      .kojo-add-btn.kojo-sent:hover .kojo-label::after {
        content: "✕ Remove";
        color: #0a0a0a;
        position: absolute;
        left: 50%;
        top: 0;
        transform: translateX(-50%);
        white-space: nowrap;
      }
      .kojo-add-btn:focus-visible { outline: 2px solid #3b82f6; outline-offset: 2px; }
    `;
    const tag = document.createElement("style");
    tag.id = "kojo-style";
    tag.textContent = css;
    document.documentElement.appendChild(tag);
  }

  // Debounced re-scan as Google re-renders (SPA navigation, infinite scroll, etc.).
  let pending = false;
  function scheduleScan() {
    if (pending) return;
    pending = true;
    setTimeout(() => { pending = false; scan(); }, 300);
  }

  function init() {
    injectStyles();
    Promise.all([loadSentPhones(), loadEmailed()]).then(() => {
      scan();
      const obs = new MutationObserver(() => scheduleScan());
      obs.observe(document.body, { childList: true, subtree: true });
      // Also re-scan when the tab regains focus (Google sometimes lazy-renders).
      window.addEventListener("focus", scheduleScan);
      // If chrome.storage changes elsewhere (another tab adds a lead), refresh the set.
      try {
        chrome.storage.onChanged.addListener((changes, area) => {
          if (area !== "local" || !changes.dygikoSentPhones) return;
          sentPhones.clear();
          (changes.dygikoSentPhones.newValue || []).forEach((p) => sentPhones.add(p));
          // Re-evaluate already-painted buttons (handles adds AND un-adds
          // performed in another tab).
          document.querySelectorAll(".kojo-actions").forEach((host) => {
            // Only the main "+ Add" button — never the Text/Email buttons.
            const btns = host.querySelectorAll(".kojo-add-btn:not(.kojo-text-btn):not(.kojo-email-btn)");
            if (btns.length === 0) return;
            // Phone is encoded as part of the click handler closure — rescan parent text instead.
            const tile = host.parentElement;
            if (!tile) return;
            const text = tile.innerText || "";
            const m = text.match(PHONE_RE);
            if (!m) return;
            if (isSent(m[0])) {
              btns.forEach((b) => paintSent(b, "Added"));
            } else {
              btns.forEach((b) => paintUnsent(b));
            }
          });
        });
      } catch {}
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init, { once: true });
  } else {
    init();
  }
})();
