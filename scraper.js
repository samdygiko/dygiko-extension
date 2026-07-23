// Runs in the page's MAIN world via chrome.scripting.executeScript.
// Returns { name, phone, address, category, googleMapsUrl } — best-effort.
// Designed to handle the Google search Knowledge Panel and Google Maps.
function kojoScrape() {
  const cleanText = (s) => (s || "").replace(/\s+/g, " ").trim();
  const visibleText = () => document.body && document.body.innerText ? document.body.innerText : "";

  // ── Business name ────────────────────────────────────────────
  function findName() {
    const selectors = [
      'h2[data-attrid="title"] span',
      'h2[data-attrid="title"]',
      '[data-attrid="title"] span',
      'h1.DUwDvf',
      '[role="main"] h1',
      'h1',
    ];
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      const text = cleanText(el && el.innerText);
      if (text && text.length < 120 && !/^google$/i.test(text)) return text;
    }
    // Knowledge panel fallback: look for span just above the rating stars.
    const rating = document.querySelector('span.Aq14fc, span[aria-label*="out of"], [aria-label*="stars"]');
    if (rating) {
      let cur = rating.closest('div');
      while (cur) {
        const h = cur.querySelector('h2, h1, [role="heading"]');
        if (h) {
          const t = cleanText(h.innerText);
          if (t) return t;
        }
        cur = cur.parentElement;
      }
    }
    // Last resort: page title minus " - Google Search" etc.
    return cleanText((document.title || "").replace(/-\s*google\s*(search|maps).*$/i, ""));
  }

  // ── Phone ────────────────────────────────────────────────────
  function findPhone() {
    // 1. tel: links
    const telLink = document.querySelector('a[href^="tel:"]');
    if (telLink) {
      const raw = telLink.getAttribute("href").replace(/^tel:/i, "");
      if (raw) return raw.trim();
    }
    // 2. Maps phone button
    const mapsPhone = document.querySelector('button[data-item-id^="phone:tel:"], [data-item-id^="phone:tel:"]');
    if (mapsPhone) {
      const id = mapsPhone.getAttribute("data-item-id") || "";
      const m = id.match(/phone:tel:(.+)$/);
      if (m && m[1]) return m[1].trim();
    }
    // 3. Knowledge panel phone span
    const kpPhone = document.querySelector('[data-attrid="kc:/local:phone"] span, [data-attrid$=":phone"] span');
    if (kpPhone) {
      const t = cleanText(kpPhone.innerText);
      if (t) return t;
    }
    // 4. UK regex over visible text
    const ukRegex = /\b(?:\+?44\s?|0)(?:7\d{3}|1\d{2,3}|2\d|3\d{2,3}|800|808)[\s-]?\d{3,4}[\s-]?\d{3,4}\b/;
    const m = visibleText().match(ukRegex);
    if (m) return m[0].trim();
    return "";
  }

  // ── Address ──────────────────────────────────────────────────
  function findAddress() {
    const selectors = [
      '[data-attrid="kc:/location/location:address"] span',
      '[data-attrid$=":address"] span',
      'button[data-item-id="address"] .Io6YTe',
      '[data-item-id="address"] .Io6YTe',
      'button[data-item-id="address"]',
    ];
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      const t = cleanText(el && (el.innerText || el.textContent));
      if (t) return t;
    }
    // UK postcode regex pulled from visible text — back-extend a sentence.
    const pc = visibleText().match(/[A-Z]{1,2}\d[A-Z\d]?\s?\d[A-Z]{2}/);
    if (pc) {
      const text = visibleText();
      const i = text.indexOf(pc[0]);
      if (i > 0) {
        const start = Math.max(0, i - 80);
        const window = text.slice(start, i + pc[0].length);
        const last = window.split("\n").pop() || window;
        return cleanText(last);
      }
      return pc[0];
    }
    return "";
  }

  // ── Category (e.g. "Barber shop") ────────────────────────────
  function findCategory() {
    const selectors = [
      'button[jsaction*="category"]',
      '[data-attrid="kc:/local:one_line_summary"] span',
      'span.YhemCb',
    ];
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      const t = cleanText(el && el.innerText);
      if (t && t.length < 80) return t;
    }
    return "";
  }

  // ── Google Maps URL (if on Maps, use current href; otherwise blank) ──
  function findGoogleMapsUrl() {
    if (/google\.[^/]+\/maps/i.test(location.href)) return location.href;
    const anchor = document.querySelector('a[href*="google.com/maps"], a[href*="/maps/place/"]');
    if (anchor) return anchor.href;
    return "";
  }

  // ── Opening hours ────────────────────────────────────────────
  // Two outputs:
  //   weekly  → { mon:[["09:00","17:00"]], tue:[...], ... }  (24h HH:MM ranges)
  //   status  → visible snapshot string e.g. "Open ⋅ Closes 7 pm"
  // Weekly is preferred (CRM can compute open-now at any time). On a single
  // place/detail view (Maps place panel, or KP) the weekly table is usually
  // present; we parse it. Status is always captured as a fallback.
  function dayKeyFromText(s) {
    const t = (s || "").toLowerCase();
    if (/\bsun/.test(t)) return "sun";
    if (/\bmon/.test(t)) return "mon";
    if (/\btue/.test(t)) return "tue";
    if (/\bwed/.test(t)) return "wed";
    if (/\bthu/.test(t)) return "thu";
    if (/\bfri/.test(t)) return "fri";
    if (/\bsat/.test(t)) return "sat";
    return "";
  }
  // "7 pm" / "7:30 PM" / "09:00" / "12 noon" / "midnight" → "HH:MM" (24h).
  function to24h(raw) {
    let s = (raw || "").toLowerCase().trim();
    if (!s) return null;
    if (/midnight|^12\s*am$/.test(s)) return "00:00";
    if (/noon|^12\s*pm$/.test(s)) return "12:00";
    const m = s.match(/(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/);
    if (!m) return null;
    let h = parseInt(m[1], 10);
    const min = m[2] ? parseInt(m[2], 10) : 0;
    const ap = m[3];
    if (ap === "pm" && h < 12) h += 12;
    if (ap === "am" && h === 12) h = 0;
    if (h > 23 || min > 59) return null;
    return String(h).padStart(2, "0") + ":" + String(min).padStart(2, "0");
  }
  // Parse a per-day hours line like "9 AM–7 PM", "Open 24 hours", "Closed",
  // or "9 AM–1 PM, 2–6 PM" into an array of ["HH:MM","HH:MM"] ranges.
  function parseRanges(text) {
    const t = (text || "").toLowerCase().replace(/\s+/g, " ").trim();
    if (!t) return null;
    if (/closed/.test(t)) return [];
    if (/open 24|24 hours/.test(t)) return [["00:00", "23:59"]];
    const ranges = [];
    // Split on commas (multiple windows per day), then on an en/em/hyphen dash + "to".
    for (const part of t.split(",")) {
      const m = part.split(/\s*(?:–|—|-|to)\s*/);
      if (m.length >= 2) {
        const open = to24h(m[0]);
        const close = to24h(m[1]);
        if (open && close) ranges.push([open, close]);
      }
    }
    return ranges.length ? ranges : null;
  }
  function findWeeklyHours() {
    const weekly = {};
    // (a) Google Maps place panel: each day is a <tr> with day name + hours,
    // and rows carry an aria-label like "Monday, 9 AM to 7 PM".
    const labelled = document.querySelectorAll('[aria-label*=" to "], tr[aria-label], li[aria-label]');
    for (const el of labelled) {
      const label = el.getAttribute("aria-label") || "";
      const dk = dayKeyFromText(label.split(",")[0]);
      if (!dk || weekly[dk]) continue;
      const after = label.includes(",") ? label.slice(label.indexOf(",") + 1) : "";
      const ranges = parseRanges(after);
      if (ranges) weekly[dk] = ranges;
    }
    if (Object.keys(weekly).length >= 3) return weekly;
    // (b) Knowledge-Panel / Maps hours table: rows of "<day> <hours>".
    const rows = document.querySelectorAll(
      'table[class*="WgFkxc"] tr, [data-attrid="kc:/location/location:hours"] tr, .t39EBf tr, table tr'
    );
    for (const tr of rows) {
      const cells = tr.querySelectorAll("td, th");
      if (cells.length < 2) continue;
      const dk = dayKeyFromText(cleanText(cells[0].innerText));
      if (!dk || weekly[dk]) continue;
      const ranges = parseRanges(cleanText(cells[1].innerText));
      if (ranges) weekly[dk] = ranges;
    }
    return Object.keys(weekly).length >= 3 ? weekly : null;
  }
  // Visible open/closed snapshot string near the top of the listing.
  function findHoursStatus() {
    const sel = [
      '[aria-label*="Closes"]', '[aria-label*="Opens"]',
      '.ZDu9vd', '.o0Svhf', '[jsaction*="openhours"]',
    ];
    for (const s of sel) {
      const el = document.querySelector(s);
      const t = cleanText(el && (el.innerText || el.getAttribute("aria-label")));
      if (t && /open|closed/i.test(t) && t.length < 80) return t;
    }
    const m = visibleText().match(/(Open|Closed|Open 24 hours)[^\n]{0,40}?(Closes|Opens)?[^\n]{0,12}/i);
    if (m && m[0].length < 80) return cleanText(m[0]);
    return "";
  }

  return {
    name: findName(),
    phone: findPhone(),
    address: findAddress(),
    category: findCategory(),
    googleMapsUrl: findGoogleMapsUrl(),
    hoursWeekly: findWeeklyHours(),
    hoursStatus: findHoursStatus(),
    sourceUrl: location.href,
  };
}

// Self-invoking so executeScript can return the result directly.
kojoScrape();
