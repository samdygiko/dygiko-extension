// Google Maps call tracker.
//
// The map itself is a WebGL canvas, so the pins you see are painted pixels —
// there is nothing to attach a button to. The place panel that opens when you
// click a pin IS real DOM, so that is where this hooks in. You have to open a
// place to read its phone number anyway, so it costs no extra clicks.
//
// Anchors on Google's `data-item-id` attributes rather than class names —
// those class names change constantly, `data-item-id` does not.
//
// Status is written to the SHARED registry, so Kojo and Dygiko both see it and
// neither rings a business the other has already called.

(() => {
  const BRAND = "dygiko";
  const SITE = "https://www.dygiko.com";
  // Deposit taken to hold a consultation slot, credited against their first
  // invoice. A booking that costs nothing is a booking that gets forgotten.
  const DEPOSIT = 25;
  const ACCENT = "#b0ff00";
  const ACCENT_TEXT = "#080808";

  const STATUS_LABEL = {
    called: "Called",
    not_interested: "Not interested",
    booked: "Demo booked",
    callback: "Call back",
    client: "Client",
  };
  const STATUS_COLOUR = {
    called: "#7aa800",
    not_interested: "#ef4444",
    booked: "#22c55e",
    callback: "#fbbf24",
    client: "#a855f7",
  };

  // Reloading or updating the extension tears the bridge out from under any
  // content script already running on an open page. The script keeps going,
  // but `chrome.runtime` becomes undefined and every call throws
  // "Cannot read properties of undefined (reading 'sendMessage')" — once per
  // panel change, forever, because the MutationObserver keeps firing.
  //
  // There is no way to reconnect from here: the page has to be reloaded. So
  // detect it, say so plainly, and stop trying.
  let DEAD = false;
  let observer = null;
  let timer = null;

  function alive() {
    try {
      return !DEAD && typeof chrome !== "undefined" && !!chrome.runtime && !!chrome.runtime.id;
    } catch {
      return false; // accessing chrome.runtime.id can itself throw once orphaned
    }
  }

  function die() {
    if (DEAD) return;
    DEAD = true;
    try { if (observer) observer.disconnect(); } catch {}
    clearTimeout(timer);
    showReloadBar();
  }

  /** sendMessage that resolves null instead of throwing when orphaned. */
  function msg(payload) {
    return new Promise((resolve) => {
      if (!alive()) { die(); resolve(null); return; }
      try {
        chrome.runtime.sendMessage(payload, (res) => {
          // lastError must be read or Chrome logs it as an uncaught error.
          if (chrome.runtime.lastError) { die(); resolve(null); return; }
          resolve(res);
        });
      } catch {
        die();
        resolve(null);
      }
    });
  }

  /** Replaces the toolbar with a plain instruction when the context is gone. */
  function showReloadBar() {
    const stale = document.querySelector(".dygiko-tracker");
    if (stale) stale.remove();
    const col = panelRect();
    const bar = document.createElement("div");
    bar.className = "dygiko-tracker dygiko-tracker-dead";
    bar.style.cssText =
      `position:fixed;left:${col.left}px;top:${panelTop()}px;width:${col.width}px;` +
      "display:flex;gap:10px;align-items:center;padding:11px 13px;" +
      "background:#fffbeb;border:1px solid #fcd34d;border-radius:12px;" +
      "box-shadow:0 6px 20px rgba(11,27,59,0.16);font-family:Roboto,Arial,sans-serif;" +
      "box-sizing:border-box;z-index:2147483000;font-size:13px;color:#92400e;";
    const text = document.createElement("span");
    text.style.cssText = "flex:1;line-height:1.4;";
    text.textContent = "Extension was reloaded — refresh this page to reconnect.";
    const btn = document.createElement("button");
    btn.textContent = "Refresh";
    btn.style.cssText =
      "border:none;border-radius:8px;padding:7px 13px;cursor:pointer;" +
      "background:#92400e;color:#fff;font-size:12px;font-weight:600;";
    btn.addEventListener("click", () => location.reload());
    bar.appendChild(text);
    bar.appendChild(btn);
    document.body.appendChild(bar);
  }

  const normalize = (raw) => {
    let d = String(raw || "").replace(/\D/g, "");
    if (!d) return "";
    if (d.startsWith("44")) d = d.slice(2);
    if (d.startsWith("0")) d = d.slice(1);
    return d;
  };

  // UK mobiles are 07… nationally, which normalises to a leading 7 and ten
  // digits. Only used now to decide whether the deposit link can be texted —
  // a text to a landline silently never arrives.
  const isMobile = (raw) => {
    const d = normalize(raw);
    return d.length === 10 && d.startsWith("7");
  };

  // How many times this number has been dialled from here. Kept in local
  // storage rather than the shared registry: it answers "have I already tried
  // this one today", which is a per-caller question. Loaded once into memory
  // so the chip can render synchronously.
  const CALLS_KEY = "dygikoCallCounts";
  let CALLS = {};

  function loadCalls() {
    return new Promise((resolve) => {
      if (!alive()) { resolve(); return; }
      try {
        chrome.storage.local.get([CALLS_KEY], (r) => {
          if (!chrome.runtime.lastError) CALLS = (r && r[CALLS_KEY]) || {};
          resolve();
        });
      } catch {
        resolve();
      }
    });
  }

  function bumpCall(key) {
    if (!key) return 0;
    CALLS[key] = (CALLS[key] || 0) + 1;
    if (alive()) {
      try { chrome.storage.local.set({ [CALLS_KEY]: CALLS }); } catch { /* orphaned */ }
    }
    return CALLS[key];
  }

  const cache = new Map(); // normalized phone -> record

  // Identity comes from whoever is signed into the CRM — crm-identity.js
  // stores it when you open dygiko.com/crm. No prompting: the extension
  // has no business asking for a name the CRM already knows.
  let ME = "";
  let ME_UID = "";

  // A record is only valid if crm-identity.js wrote it (source "crm") and it
  // is recent. That rules out a name typed into the old prompt, and means an
  // identity goes stale rather than unlocking the extension indefinitely.
  const MAX_AGE = 14 * 24 * 60 * 60 * 1000; // 14 days
  function nameFrom(rec) {
    if (!rec || typeof rec !== "object") return "";      // legacy plain string
    if (rec.source !== "crm" || !rec.name) return "";
    if (!rec.at || Date.now() - rec.at > MAX_AGE) return "";
    return rec.name;
  }

  // The CRM account id that goes with ME, so a captured lead is owned by the
  // same account the CRM knows rather than only carrying a display name.
  function uidFrom(rec) {
    return nameFrom(rec) && rec.uid ? rec.uid : "";
  }

  function whoAmI() {
    return new Promise((resolve) => {
      if (!alive()) { die(); resolve(""); return; }
      try {
        chrome.storage.local.get(["dygikoCaller"], (r) => {
          if (chrome.runtime.lastError) { die(); resolve(""); return; }
          ME = nameFrom(r && r.dygikoCaller);
          ME_UID = uidFrom(r && r.dygikoCaller);
          resolve(ME);
        });
      } catch {
        die();
        resolve("");
      }
    });
  }

  // Pick up a sign-in or sign-out that happens in another tab while Maps is open.
  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local" || !changes.dygikoCaller) return;
      ME = nameFrom(changes.dygikoCaller.newValue);
      ME_UID = uidFrom(changes.dygikoCaller.newValue);
      const bar = document.querySelector(".dygiko-tracker");
      if (bar) { bar.remove(); render(); }
    });
  } catch {
    // Orphaned before we even got started — the reload bar covers it.
  }


  /**
   * Left edge and width of the place-panel column, measured from the title.
   * Falls back to sensible defaults if the title can't be found.
   */
  function panelRect() {
    const h1 = document.querySelector("h1");
    const box = h1 && h1.getBoundingClientRect();
    if (!box || box.width < 80) return { left: 78, width: 400 };
    // The title is inset from the column edge; back that padding out.
    const pad = 24;
    const w = Math.max(360, Math.round(box.width + pad * 2));
    return { left: Math.max(8, Math.round(box.left - pad)), width: w };
  }

  /**
   * Where to pin the toolbar vertically: just below Google's search box, at the
   * top of the panel column.
   *
   * It used to sit at the bottom of the column, which kept it clear of Google's
   * chrome but put it where the hand isn't — the panel is read top-down, so the
   * buttons were a trip to the bottom of the screen every time. Measured off
   * the real search box rather than hardcoded, because Maps moves it with the
   * window size.
   */
  function panelTop() {
    const search =
      document.querySelector("#searchboxinput") ||
      document.querySelector("form[role='search'] input");
    const box = search && search.getBoundingClientRect();
    if (!box || box.bottom < 10) return 96;
    return Math.round(box.bottom + 12);
  }

  /** Pull name / phone / address out of the open place panel. */
  function readPanel() {
    const h1 = document.querySelector('h1');
    const name = h1 ? h1.textContent.trim() : "";
    if (!name || name === "Results") return null;

    // Phone: Google tags the row data-item-id="phone:tel:+44..."; fall back to
    // any tel: link in case that ever changes.
    let phone = "";
    const phoneRow = document.querySelector('[data-item-id^="phone"]');
    if (phoneRow) {
      const id = phoneRow.getAttribute("data-item-id") || "";
      const m = id.match(/tel:(.+)$/);
      phone = m ? m[1] : (phoneRow.getAttribute("aria-label") || "").replace(/^Phone:\s*/i, "").trim();
    }
    if (!phone) {
      const tel = document.querySelector('a[href^="tel:"]');
      if (tel) phone = decodeURIComponent(tel.getAttribute("href").slice(4));
    }

    // Google renders the category as a button under the rating — this is what
    // fills the "(business type)" slot in the call script.
    let category = "";
    const catBtn = document.querySelector('button[jsaction*="category"]');
    if (catBtn) category = catBtn.textContent.trim();

    const addrRow = document.querySelector('[data-item-id="address"]');
    const address = addrRow
      ? (addrRow.getAttribute("aria-label") || "").replace(/^Address:\s*/i, "").trim()
      : "";

    return { name, phone, address, category, key: normalize(phone) };
  }

  function send(place, status, extra = {}) {
    return msg({
      type: "setContacted",
      payload: {
        phone: place.phone,
        businessName: place.name,
        // null means "leave the status alone" — used when saving a note.
        ...(status ? { status } : {}),
        brand: BRAND,
        by: ME,
        ...extra,
      },
    });
  }

  /**
   * Free-text note for the business. Saves on Enter or on blur, and
   * deliberately sends no status — jotting "ask for Dave after 3pm" shouldn't
   * mark the place as contacted.
   */
  function noteField(place, known) {
    const wrap = document.createElement("div");
    wrap.style.cssText = "flex:1 1 180px;min-width:150px;position:relative;";

    const input = document.createElement("input");
    input.type = "text";
    input.placeholder = "Notes…";
    input.value = (known && known.notes) || "";
    input.style.cssText =
      "width:100%;box-sizing:border-box;padding:7px 10px;border-radius:8px;" +
      "border:1px solid #d6e0f0;background:#fbfcfe;color:#0b1b3b;font-size:12px;" +
      "font-family:inherit;outline:none;";
    input.addEventListener("focus", () => { input.style.borderColor = ACCENT; });

    let saved = input.value;
    const save = async () => {
      const val = input.value.trim();
      if (val === saved) return;
      input.style.borderColor = "#d6e0f0";
      const res = await send(place, null, { notes: val });
      if (res && res.claimedBy) {
        cache.set(place.key, { ...(cache.get(place.key) || {}), by: res.claimedBy });
        input.style.borderColor = "#f59e0b";
        input.disabled = true;
        return;
      }
      if (res && res.ok) {
        saved = val;
        const rec = cache.get(place.key) || {};
        cache.set(place.key, { ...rec, notes: val });
        input.style.borderColor = "#22c55e";
        setTimeout(() => { input.style.borderColor = "#d6e0f0"; }, 900);
      } else {
        input.style.borderColor = "#ef4444";
      }
    };
    input.addEventListener("blur", save);
    input.addEventListener("keydown", (e) => {
      e.stopPropagation(); // Maps has single-key shortcuts; don't let them fire
      if (e.key === "Enter") { e.preventDefault(); input.blur(); }
    });

    wrap.appendChild(input);
    return wrap;
  }


  function chip(text, colour) {
    const s = document.createElement("span");
    s.textContent = text;
    s.style.cssText =
      `display:inline-block;padding:3px 9px;border-radius:999px;font-size:12px;` +
      `font-weight:600;background:${colour}22;color:${colour};border:1px solid ${colour}55;`;
    return s;
  }

  /** Tel link styled like the status buttons — one tap to dial. */
  function callButton(place, onCounted) {
    const a = document.createElement("a");
    a.href = "tel:" + place.phone.replace(/\s+/g, "");
    a.textContent = "\u260E Call";
    a.style.cssText =
      "padding:7px 12px;border-radius:8px;border:1px solid #1f3a3466;background:#1f3a3414;" +
      "color:#1f3a34;font-size:12px;font-weight:600;cursor:pointer;font-family:inherit;" +
      "text-decoration:none;display:inline-block;";
    a.addEventListener("click", (e) => {
      e.stopPropagation();
      // Counted on the dial, not on an answer — the point is to know you have
      // already tried this number, however it went.
      const count = bumpCall(place.key);
      if (onCounted) onCounted(count);
    });
    return a;
  }

  /**
   * The cold-call script, with the business type dropped in from the Maps
   * category and the caller's own name. Read it off the screen while the
   * phone is ringing; Copy puts it on the clipboard for anything else.
   */
  // Maps categories are singular ("Yoga studio"), but the script needs a
  // plural ("...custom apps for yoga studios").
  function pluralise(word) {
    const w = word.trim();
    if (!w) return w;
    // "business" needs -es; a word already ending in a single s ("opticians",
    // "hairdressers") is a plural already and is left alone.
    if (/(ss|x|z|ch|sh)$/i.test(w)) return `${w}es`;
    if (/s$/i.test(w)) return w;
    if (/[^aeiou]y$/i.test(w)) return `${w.slice(0, -1)}ies`;
    return `${w}s`;
  }

  function scriptPanel(place, onClose) {
    const raw = (place.category || "businesses like yours").toLowerCase();
    const trade = pluralise(raw);
    // ME is the CRM identity, which falls back to the login email when the
    // account has no display name — "My name's kojo.sako@gmail.com" is not a
    // cold-call opener. An address is never a name, so use the default.
    const name = ME && !ME.includes("@") ? ME : "Sam";
    const text =
      `Hi, how's it going? My name's ${name}. I saw your business on Google and ` +
      `thought I'd give you a call. I was just wondering how you're finding ` +
      `managing your admin at the moment? I build custom apps for ${trade} to ` +
      `manage all of their clients and admin, to save them the headache.`;

    const wrap = document.createElement("div");
    wrap.style.cssText = "width:100%;display:flex;flex-direction:column;gap:8px;";

    const body = document.createElement("p");
    body.textContent = text;
    body.style.cssText =
      "margin:0;font-size:13.5px;line-height:1.55;color:#0b1b3b;font-family:inherit;";

    // A prompt to yourself, not a line to read out — greyed and italic so it
    // never gets read aloud by mistake, and left out of Copy so it can't end
    // up pasted into a message to a prospect.
    const reminder = document.createElement("p");
    reminder.textContent =
      "(Don't forget we offer social media management and websites also)";
    reminder.style.cssText =
      "margin:0;font-size:12.5px;line-height:1.5;color:#7c89a3;font-style:italic;" +
      "font-family:inherit;";

    const row = document.createElement("div");
    row.style.cssText = "display:flex;gap:7px;align-items:center;";

    const copy = document.createElement("button");
    copy.type = "button";
    copy.textContent = "Copy";
    copy.style.cssText =
      "padding:6px 12px;border-radius:8px;border:1px solid #d6e0f0;background:#fff;" +
      "color:#0b1b3b;font-size:12px;font-weight:600;cursor:pointer;font-family:inherit;";
    copy.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(text);
        copy.textContent = "Copied";
        setTimeout(() => { copy.textContent = "Copy"; }, 1200);
      } catch { copy.textContent = "Press Cmd+C"; }
    });

    const close = document.createElement("button");
    close.type = "button";
    close.textContent = "Close";
    close.style.cssText =
      "padding:6px 11px;border-radius:8px;border:1px solid #d6e0f0;background:transparent;" +
      "color:#7c89a3;font-size:12px;cursor:pointer;font-family:inherit;";
    close.addEventListener("click", onClose);

    row.append(copy, close);
    wrap.append(body, reminder, row);
    return wrap;
  }

  /**
   * Post-call email. Google Maps almost never lists an email address, so this
   * asks for one — you get it on the call — plus their first name for the
   * greeting. Sends from the Dygiko Zoho account via the CRM's Zoho account so it
   * lands in Sent like anything else.
   */
  function emailPanel(place, known, onClose) {
    const wrap = document.createElement("div");
    wrap.style.cssText = "display:flex;gap:6px;align-items:center;flex-wrap:wrap;width:100%;";

    const label = document.createElement("span");
    label.textContent = "Email:";
    label.style.cssText = "font-size:12px;font-weight:600;color:#0b1b3b;line-height:1.4;";

    const field = (placeholder, width, type = "text") => {
      const i = document.createElement("input");
      i.type = type;
      i.placeholder = placeholder;
      i.style.cssText =
        `flex:0 1 ${width}px;min-width:110px;padding:7px 10px;border-radius:8px;` +
        "border:1px solid #d6e0f0;background:#fff;color:#0b1b3b;font-size:12px;" +
        "font-family:inherit;outline:none;";
      // Maps listens for single-key shortcuts on the document.
      i.addEventListener("keydown", (e) => e.stopPropagation());
      return i;
    };

    const addr = field("their@email.com", 190, "email");
    const who = field("Their name", 120);

    const sendBtn = document.createElement("button");
    sendBtn.type = "button";
    sendBtn.textContent = "Send";
    sendBtn.style.cssText =
      "padding:7px 13px;border-radius:8px;border:none;background:#2563eb;color:#fff;" +
      "font-size:12px;font-weight:600;cursor:pointer;font-family:inherit;";

    const no = document.createElement("button");
    no.type = "button";
    no.textContent = "Cancel";
    no.style.cssText =
      "padding:7px 11px;border-radius:8px;border:1px solid #d6e0f0;background:transparent;" +
      "color:#7c89a3;font-size:12px;cursor:pointer;font-family:inherit;";
    no.addEventListener("click", onClose);

    const fire = async () => {
      const to = addr.value.trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
        addr.style.borderColor = "#ef4444";
        addr.focus();
        return;
      }
      sendBtn.textContent = "Sending\u2026";
      sendBtn.disabled = true;
      const res = await msg({ type: "sendPostCall", to, name: who.value.trim() });
      if (res && res.ok) {
        sendBtn.textContent = "Sent \u2713";
        sendBtn.style.background = "#22c55e";
        if (res.from) label.textContent = `Sent from ${res.from}`;

        // Record it against the business. Appended rather than replacing, so
        // a note already typed there survives — and no status is sent, so
        // emailing someone doesn't mark them contacted.
        const line = `Sent an email to ${to}`;
        const prevNote = (known && known.notes) || "";
        const note = prevNote.includes(line)
          ? prevNote
          : prevNote ? `${prevNote} · ${line}` : line;
        send(place, null, { notes: note });
        cache.set(place.key, { ...(cache.get(place.key) || {}), notes: note });

        // Redraw rather than restoring the old buttons, so the Notes box shows
        // the new line instead of what it held when the panel opened.
        setTimeout(() => { bar.remove(); render(); }, 1400);
      } else {
        // Show what actually went wrong — "Failed" alone gives nothing to act
        // on when the cause is a mail-server rejection.
        sendBtn.textContent = "Failed";
        sendBtn.disabled = false;
        if (res && res.error) {
          label.textContent = String(res.error).slice(0, 120);
          label.style.color = "#ef4444";
          label.style.flex = "1 1 100%";
        }
        setTimeout(() => { sendBtn.textContent = "Send"; }, 2500);
      }
    };

    sendBtn.addEventListener("click", fire);
    [addr, who].forEach((i) =>
      i.addEventListener("keydown", (e) => { if (e.key === "Enter") fire(); })
    );

    wrap.append(label, addr, who, sendBtn, no);
    setTimeout(() => addr.focus(), 0);
    return wrap;
  }

  /**
   * Inline date + time picker for a booked demo. Replaces window.prompt,
   * which blocked the page and accepted any old string. Defaults to tomorrow
   * at 10:00 because that is nearly always what gets booked.
   */
  function bookingPicker(place, onConfirm, onCancel) {
    const wrap = document.createElement("div");
    wrap.style.cssText = "display:flex;gap:6px;align-items:center;flex-wrap:wrap;width:100%;";

    const d = new Date(Date.now() + 864e5);
    const pad = (n) => String(n).padStart(2, "0");

    const date = document.createElement("input");
    date.type = "date";
    date.value = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    date.min = new Date().toISOString().slice(0, 10);

    const time = document.createElement("input");
    time.type = "time";
    time.value = "10:00";
    time.step = 900; // quarter-hour steps

    for (const el of [date, time]) {
      el.style.cssText =
        "padding:6px 9px;border-radius:8px;border:1px solid #d6e0f0;background:#fff;" +
        "color:#0b1b3b;font-size:12px;font-family:inherit;outline:none;";
      el.addEventListener("keydown", (e) => e.stopPropagation());
    }

    /**
     * Opens the Teams "New meeting" form with the slot, subject and business
     * details already filled in, using whichever Microsoft account is signed
     * into the browser.
     *
     * Teams rather than an Outlook calendar compose, because a meeting
     * scheduled in Teams gets its join link automatically — the Outlook
     * deeplink has no parameter for the "Teams meeting" toggle.
     *
     * The deeplink's own subject/startTime params are ignored on the free
     * Teams plan (the form opens blank at the next half hour regardless), so
     * the booking is stashed in storage and teams-fill.js types it into the
     * form once it appears. The params are still sent in case a paid plan
     * honours them.
     */
    const openTeams = (iso) => {
      const start = new Date(iso);
      const end = new Date(start.getTime() + 30 * 60000); // 30-minute consultation
      const local = (d) =>
        `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
        `T${pad(d.getHours())}:${pad(d.getMinutes())}:00`;

      const body = [
        `Consultation call with ${place.name}.`,
        place.phone ? `Phone: ${place.phone}` : "",
        place.address ? `Address: ${place.address}` : "",
        "",
        "Booked via the Dygiko call tracker.",
      ].filter(Boolean).join("\n");

      // Teams wants ISO 8601 with the UTC offset, not a bare local time.
      const offset = (d) => {
        const mins = -d.getTimezoneOffset();
        const sign = mins >= 0 ? "+" : "-";
        const abs = Math.abs(mins);
        return `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
      };
      const stamp = (d) => `${local(d)}${offset(d)}`;

      const qs = new URLSearchParams({
        subject: `Dygiko \u2014 consultation call with ${place.name}`,
        startTime: stamp(start),
        endTime: stamp(end),
        content: body,
      });
      const title = `Dygiko \u2014 consultation call with ${place.name}`;
      const url = `https://teams.microsoft.com/l/meeting/new?${qs}`;

      // Hand the details to teams-fill.js, then let the worker reuse the
      // existing Teams tab rather than stacking up a new one per booking.
      const go = () => msg({ type: "openTeams", url });
      if (alive()) {
        try {
          chrome.storage.local.set(
            { dygikoPendingMeeting: { title, details: body, at: Date.now() } },
            go
          );
        } catch {
          go();
        }
      } else {
        go();
      }
    };

    const teams = document.createElement("button");
    teams.type = "button";
    teams.textContent = "Teams";
    teams.title = "Save the booking and open Teams with the meeting filled in";
    teams.style.cssText =
      "padding:7px 13px;border-radius:8px;border:none;background:#4b53bc;color:#fff;" +
      "font-size:12px;font-weight:600;cursor:pointer;font-family:inherit;";
    teams.addEventListener("click", async () => {
      if (!date.value) { date.style.borderColor = "#ef4444"; return; }
      const iso = `${date.value}T${time.value || "10:00"}`;
      teams.textContent = "Saving\u2026";
      teams.disabled = true;
      openTeams(iso);
      await onConfirm(iso);
    });

    const ok = document.createElement("button");
    ok.type = "button";
    ok.textContent = "Confirm";
    ok.style.cssText =
      "padding:7px 13px;border-radius:8px;border:none;background:#22c55e;color:#fff;" +
      "font-size:12px;font-weight:600;cursor:pointer;font-family:inherit;";

    const no = document.createElement("button");
    no.type = "button";
    no.textContent = "Cancel";
    no.style.cssText =
      "padding:7px 11px;border-radius:8px;border:1px solid #d6e0f0;background:transparent;" +
      "color:#7c89a3;font-size:12px;cursor:pointer;font-family:inherit;";

    ok.addEventListener("click", async () => {
      if (!date.value) { date.style.borderColor = "#ef4444"; return; }
      ok.textContent = "Saving\u2026";
      ok.disabled = true;
      await onConfirm(`${date.value}T${time.value || "10:00"}`);
    });
    no.addEventListener("click", onCancel);

    const label = document.createElement("span");
    label.textContent = "Demo:";
    label.style.cssText = "font-size:12px;font-weight:600;color:#0b1b3b;";

    wrap.append(label, date, time, ok, teams, no);
    return wrap;
  }

  /**
   * Shown once a demo is booked: the £25 deposit link, ready to text.
   *
   * The link is a plain checkout URL rather than anything generated per
   * prospect — no order exists until they actually pay, so there is nothing
   * to clean up if they never do.
   */
  function depositPanel(place, iso, onDone) {
    const wrap = document.createElement("div");
    wrap.style.cssText = "display:flex;gap:7px;align-items:center;flex-wrap:wrap;width:100%;";

    const link = `${SITE}/checkout?deposit=${DEPOSIT}`;
    const when = iso
      ? new Date(iso).toLocaleString("en-GB", {
          weekday: "short", day: "numeric", month: "short",
          hour: "2-digit", minute: "2-digit",
        })
      : "";
    const body =
      `Hi${place.name ? " " + place.name : ""}, thanks for your time — ` +
      `your consultation is booked${when ? " for " + when : ""}. ` +
      `Here's the \u00a3${DEPOSIT} deposit to hold the slot, which comes straight off ` +
      `your first invoice: ${link}`;

    const label = document.createElement("span");
    label.textContent = `\u00a3${DEPOSIT} deposit:`;
    label.style.cssText = "font-size:12px;font-weight:600;color:#0b1b3b;";

    const mobile = isMobile(place.phone);

    const text = document.createElement("button");
    text.type = "button";
    text.textContent = mobile ? "\u2709 Text link" : "\u2709 Text link (landline)";
    text.title = mobile
      ? "Open Messages with the deposit link ready to send"
      : "This is a landline \u2014 a text won't arrive. Copy the link and email it instead.";
    text.disabled = !mobile;
    text.style.cssText =
      "padding:7px 13px;border-radius:8px;border:none;" +
      `background:${mobile ? "#22c55e" : "#cbd5e1"};color:#fff;` +
      `font-size:12px;font-weight:600;cursor:${mobile ? "pointer" : "not-allowed"};` +
      "font-family:inherit;";
    text.addEventListener("click", () => {
      // sms: with a body is what opens Messages with the text already written.
      const to = (place.phone || "").replace(/\s/g, "");
      window.open(`sms:${to}${to ? "&" : "?"}body=${encodeURIComponent(body)}`, "_blank");
    });

    const copy = document.createElement("button");
    copy.type = "button";
    copy.textContent = "Copy link";
    copy.style.cssText =
      "padding:7px 11px;border-radius:8px;border:1px solid #d6e0f0;background:transparent;" +
      "color:#44516b;font-size:12px;cursor:pointer;font-family:inherit;";
    copy.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(link);
        copy.textContent = "Copied";
      } catch {
        copy.textContent = "Copy failed";
      }
      setTimeout(() => { copy.textContent = "Copy link"; }, 1500);
    });

    const skip = document.createElement("button");
    skip.type = "button";
    skip.textContent = "Skip";
    skip.style.cssText =
      "padding:7px 11px;border-radius:8px;border:none;background:transparent;" +
      "color:#7c89a3;font-size:12px;cursor:pointer;font-family:inherit;";
    skip.addEventListener("click", onDone);

    wrap.append(label, text, copy, skip);
    return wrap;
  }

  function actionButton(label, colour, onClick) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    b.style.cssText =
      `padding:7px 11px;border-radius:8px;border:1px solid ${colour}66;background:${colour}18;` +
      `color:${colour};font-size:12px;font-weight:600;cursor:pointer;font-family:inherit;`;
    b.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      onClick(b);
    });
    return b;
  }

  async function render() {
    if (DEAD) return;
    const place = readPanel();
    // Panel closed (back to the results list) — clear the overlay so it can't
    // sit there showing a business you've navigated away from.
    if (!place) {
      const stale = document.querySelector(".dygiko-tracker");
      if (stale) stale.remove();
      return;
    }



    // Already drawn for this place? Leave it alone.
    const existing = document.querySelector(".dygiko-tracker");
    if (existing && existing.dataset.place === place.name) return;
    if (existing) existing.remove();

    const bar = document.createElement("div");
    bar.className = "dygiko-tracker";
    bar.dataset.place = place.name;
    // Deliberately a FIXED overlay rather than an element inside Google's
    // panel. Injecting into their DOM meant it got buried below the fold,
    // clipped by their scroll container, or lost whenever they reshuffle the
    // layout. Pinned over the bottom of the panel column it is always visible,
    // never scrolls away, and does not depend on finding the right container.
    // Match the panel column's real geometry rather than assuming it — Google
    // varies the panel width with the window, and a hardcoded left/width
    // overhangs onto the map.
    const col = panelRect();
    const known = cache.get(place.key);
    // Tint the whole card in the status colour once one is set — red for not
    // interested, green for booked. Carries the state at a glance, so the
    // status doesn't need repeating on a button as well.
    const st = known && known.status;
    const tint = st ? STATUS_COLOUR[st] || ACCENT : null;
    bar.style.cssText =
      `position:fixed;left:${col.left}px;top:${panelTop()}px;width:${col.width}px;` +
      "display:flex;gap:7px;align-items:center;flex-wrap:wrap;padding:10px 12px;" +
      // Layered over solid white, not used as a translucent fill — an alpha
      // background let the place photo show straight through the card and
      // made every button unreadable.
      `background:${tint ? `linear-gradient(${tint}1f, ${tint}1f), #ffffff` : "#ffffff"};` +
      `border:1px solid ${tint ? tint + "66" : "#d6e0f0"};border-radius:12px;` +
      "box-shadow:0 6px 20px rgba(11,27,59,0.16);font-family:Roboto,Arial,sans-serif;" +
      "box-sizing:border-box;z-index:2147483000;";

    const title = document.createElement("span");
    title.textContent = place.name;
    title.style.cssText =
      "font-size:13px;font-weight:700;color:#0b1b3b;margin-right:2px;max-width:190px;" +
      "overflow:hidden;text-overflow:ellipsis;white-space:nowrap;";
    bar.appendChild(title);

    // How many times this number has been dialled. Hidden until the first
    // call — no chip is itself the signal that it's untouched.
    let callChip = null;
    const showCalls = (count) => {
      if (!count) return;
      if (callChip) {
        callChip.textContent = `\u00d7${count}`;
        return;
      }
      callChip = chip(`\u00d7${count}`, "#2563eb");
      callChip.title = "Times you've dialled this number";
      title.insertAdjacentElement("afterend", callChip);
    };
    if (place.key) showCalls(CALLS[place.key] || 0);

    if (!place.key) {
      bar.appendChild(chip("No phone listed", "#7c89a3"));
      document.body.appendChild(bar);
      return;
    }

    // Locked. Nothing below this renders, so no call can be logged
    // anonymously and no lead can be claimed without a name against it.
    if (!ME) {
      bar.style.background = "#fffaf0";
      bar.style.borderColor = "#f0c37a";

      const lock = document.createElement("span");
      lock.textContent = "\uD83D\uDD12";
      lock.style.cssText = "font-size:15px;";

      const msg = document.createElement("span");
      msg.textContent = "Sign in to your CRM to use the call tracker";
      msg.style.cssText =
        "font-size:13px;font-weight:600;color:#8a5a00;flex:1 1 auto;";

      const link = document.createElement("a");
      link.href = "https://www.dygiko.com/crm";
      link.target = "_blank";
      link.rel = "noopener";
      link.textContent = "Open CRM \u2197";
      link.style.cssText =
        "padding:7px 13px;border-radius:8px;border:none;background:#8a5a00;color:#fff;" +
        "font-size:12px;font-weight:600;text-decoration:none;font-family:inherit;";

      bar.append(lock, msg, link);
      document.body.appendChild(bar);
      return;
    }

    // Someone else is already working this one. Show who and stop, rather
    // than offering buttons that would let two people call the same shop.
    const owner = known && known.by;
    if (owner && ME && owner !== ME) {
      const who = known.brand && known.brand !== BRAND ? `${owner} (${known.brand})` : owner;
      bar.appendChild(chip(`Being worked by ${who}`, "#f59e0b"));
      if (known.notes) {
        const n = document.createElement("span");
        n.textContent = known.notes;
        n.style.cssText = "font-size:12px;color:#7c89a3;flex:1 1 160px;min-width:120px;";
        bar.appendChild(n);
      }
      document.body.appendChild(bar);
      return;
    }

    if (known && known.status) {
      const colour = STATUS_COLOUR[known.status] || ACCENT;
      const who = known.brand && known.brand !== BRAND ? ` · ${known.brand}` : "";
      bar.appendChild(chip(`${STATUS_LABEL[known.status] || known.status}${who}`, colour));

      // Undo — mis-taps happen, and testing shouldn't leave a fake booking
      // sitting in the shared registry with nothing to clear it.
      bar.appendChild(
        actionButton("\u21ba Undo", "#7c89a3", async (btn) => {
          btn.textContent = "\u2026";
          const res = await msg({ type: "clearContacted", phone: place.phone, by: ME });
          if (res && res.ok) {
            cache.delete(place.key);
            bar.remove();
            refresh();
          } else {
            btn.textContent = "Failed";
            setTimeout(() => { btn.textContent = "\u21ba Undo"; }, 1500);
          }
        })
      );
      if (known.bookingDateTime) {
        const d = new Date(known.bookingDateTime);
        if (!isNaN(d)) {
          bar.appendChild(
            chip(
              d.toLocaleString("en-GB", {
                weekday: "short", day: "numeric", month: "short",
                hour: "numeric", minute: "2-digit", hour12: true,
              }),
              STATUS_COLOUR.booked
            )
          );
        }
      }
    }

    const commit = async (status, extra, fail) => {
      const res = await send(place, status, extra);
      if (res && res.claimedBy) {
        // Someone claimed it between the page loading and this click.
        cache.set(place.key, { ...(cache.get(place.key) || {}), by: res.claimedBy });
        bar.remove();
        render();
        return;
      }
      if (res && res.ok) {
        // A booked demo should exist as a lead in the CRM, not only as a
        // status on the shared registry.
        if (status === "booked") {
          msg({
            type: "addLead",
            lead: {
              businessName: place.name,
              phone: place.phone,
              address: place.address,
              bookingDateTime: extra.bookingDateTime || "",
              notes: "Demo booked from Google Maps",
              // Attribute the lead to whoever is signed into the CRM on this
              // device, so it lands under their name and not nobody's.
              ownerUid: ME_UID,
              ownerName: ME,
            },
          });
        }
        cache.set(place.key, { ...(cache.get(place.key) || {}), status, brand: BRAND, ...extra });
        if (status === "booked") {
          // Keep the bar up one more beat to offer the deposit link — the
          // moment right after booking is the only time they're expecting it.
          bar.replaceChildren(
            depositPanel(place, extra.bookingDateTime || "", () => { bar.remove(); render(); })
          );
          return;
        }
        bar.remove();
        render();
      } else if (fail) {
        fail();
      }
    };

    const mark = (status, label) =>
      actionButton(label, STATUS_COLOUR[status], async (btn) => {
        const original = btn.textContent;

        if (status === "booked") {
          // Swap the button row for the picker, in place. Cancel puts it back.
          const prev = [...bar.childNodes];
          bar.replaceChildren(
            bookingPicker(
              place,
              (iso) => commit("booked", { bookingDateTime: iso }),
              () => bar.replaceChildren(...prev)
            )
          );
          return;
        }

        btn.textContent = "…";
        await commit(status, {}, () => {
          btn.textContent = "Failed";
          setTimeout(() => { btn.textContent = original; }, 1500);
        });
      });

    // No "Called" button on purpose — a dial with no answer isn't contact,
    // and marking it as such would make you skip a business you never spoke
    // to. Status only moves once someone actually responds.
    bar.appendChild(callButton(place, showCalls));

    bar.appendChild(
      actionButton("\u2630 Script", "#6366f1", () => {
        const prev = [...bar.childNodes];
        bar.replaceChildren(scriptPanel(place, () => bar.replaceChildren(...prev)));
      })
    );
    bar.appendChild(
      actionButton("\u2709 Email", "#2563eb", () => {
        const prev = [...bar.childNodes];
        bar.replaceChildren(emailPanel(place, known, () => bar.replaceChildren(...prev)));
      })
    );
    // Skip the button for whatever it already is — setting it again does
    // nothing, and it read as the status being listed twice.
    if (st !== "not_interested") bar.appendChild(mark("not_interested", "✕ Not interested"));
    if (st !== "booked") bar.appendChild(mark("booked", "📅 Demo booked"));
    bar.appendChild(noteField(place, known));

    document.body.appendChild(bar);
  }

  /** Warm the cache for whatever is on screen, then draw. */
  async function refresh() {
    const place = readPanel();
    if (!place || !place.key) { render(); return; }
    if (!cache.has(place.key)) {
      const res = await msg({ type: "getContacted", phones: [place.key] });
      if (DEAD) return; // orphaned mid-lookup; the reload bar is already up
      const rec = res && res.contacts ? res.contacts[place.key] : null;
      cache.set(place.key, rec || {});
    }
    render();
  }

  // Maps is a single-page app — the panel swaps without a navigation, so watch
  // the DOM rather than the URL. Debounced: Maps mutates constantly.
  observer = new MutationObserver(() => {
    if (DEAD) return;
    clearTimeout(timer);
    timer = setTimeout(refresh, 450);
  });
  observer.observe(document.body, { childList: true, subtree: true });
  // Identity first — the claim check is meaningless without it. Call counts
  // load alongside so the chip can render on the first paint.
  Promise.all([whoAmI(), loadCalls()]).then(() => setTimeout(refresh, 900));
})();
