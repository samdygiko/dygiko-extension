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

  const normalize = (raw) => {
    let d = String(raw || "").replace(/\D/g, "");
    if (!d) return "";
    if (d.startsWith("44")) d = d.slice(2);
    if (d.startsWith("0")) d = d.slice(1);
    return d;
  };

  const cache = new Map(); // normalized phone -> record


  /** The scrollable place-panel column, found by walking up from the title. */
  function panelScroller() {
    let el = document.querySelector("h1");
    while (el && el !== document.body) {
      const oy = getComputedStyle(el).overflowY;
      if ((oy === "auto" || oy === "scroll") && el.scrollHeight > el.clientHeight + 40) return el;
      el = el.parentElement;
    }
    return null;
  }

  /**
   * Where to put the bar. Preference order, most to least specific — Google
   * reshuffles this panel often, so each is a fallback for the one above.
   *   1. top of the scrollable panel column (sticky lives here)
   *   2. just above the address/phone list
   *   3. straight after the title block
   */
  function insertionPoint() {
    const scroller = panelScroller();
    if (scroller && scroller.firstElementChild) {
      return { host: scroller, before: scroller.firstElementChild };
    }
    const addr = document.querySelector('[data-item-id="address"]');
    const addrBlock = addr && addr.closest("div[role='region'], div");
    if (addrBlock && addrBlock.parentElement) {
      return { host: addrBlock.parentElement, before: addrBlock };
    }
    const h1 = document.querySelector("h1");
    if (h1 && h1.parentElement && h1.parentElement.parentElement) {
      return { host: h1.parentElement.parentElement, before: h1.parentElement.nextElementSibling };
    }
    return null;
  }

  function place_insert(host, before, bar) {
    if (before && before.parentElement === host) host.insertBefore(bar, before);
    else host.appendChild(bar);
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

    const addrRow = document.querySelector('[data-item-id="address"]');
    const address = addrRow
      ? (addrRow.getAttribute("aria-label") || "").replace(/^Address:\s*/i, "").trim()
      : "";

    return { name, phone, address, key: normalize(phone) };
  }

  function send(place, status, extra = {}) {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage(
        {
          type: "setContacted",
          payload: {
            phone: place.phone,
            businessName: place.name,
            status,
            brand: BRAND,
            ...extra,
          },
        },
        (res) => resolve(res)
      );
    });
  }

  function chip(text, colour) {
    const s = document.createElement("span");
    s.textContent = text;
    s.style.cssText =
      `display:inline-block;padding:3px 9px;border-radius:999px;font-size:12px;` +
      `font-weight:600;background:${colour}22;color:${colour};border:1px solid ${colour}55;`;
    return s;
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
    const place = readPanel();
    if (!place) return;

    const spot = insertionPoint();
    if (!spot) return;
    const { host, before } = spot;

    // Already drawn for this place? Leave it alone.
    const existing = document.querySelector(".dygiko-tracker");
    if (existing && existing.dataset.place === place.name) return;
    if (existing) existing.remove();

    const bar = document.createElement("div");
    bar.className = "dygiko-tracker";
    bar.dataset.place = place.name;
    bar.style.cssText =
      "display:flex;gap:7px;align-items:center;flex-wrap:wrap;margin:0 0 8px;padding:10px 12px;" +
      "background:#f6f8fc;border-bottom:1px solid #e4ebf5;font-family:inherit;" +
      // Sticks to the top of the panel, so it stays visible however far you
      // scroll through hours, reviews and the rest.
      "position:sticky;top:0;z-index:20;box-shadow:0 2px 6px rgba(11,27,59,0.06);";

    if (!place.key) {
      bar.appendChild(chip("No phone listed", "#7c89a3"));
      place_insert(host, before, bar);
      return;
    }

    const known = cache.get(place.key);
    if (known && known.status) {
      const colour = STATUS_COLOUR[known.status] || ACCENT;
      const who = known.brand && known.brand !== BRAND ? ` · ${known.brand}` : "";
      bar.appendChild(chip(`${STATUS_LABEL[known.status] || known.status}${who}`, colour));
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

    const mark = (status, label) =>
      actionButton(label, STATUS_COLOUR[status], async (btn) => {
        const original = btn.textContent;
        btn.textContent = "…";
        let extra = {};
        if (status === "booked") {
          const when = window.prompt("Demo date and time (e.g. 2026-08-27 14:30)");
          if (!when) { btn.textContent = original; return; }
          extra.bookingDateTime = when.trim().replace(" ", "T");
        }
        const res = await send(place, status, extra);
        if (res && res.ok) {
          cache.set(place.key, { status, brand: BRAND, ...extra });
          bar.remove();
          render();
        } else {
          btn.textContent = "Failed";
          setTimeout(() => { btn.textContent = original; }, 1500);
        }
      });

    // No "Called" button on purpose — a dial with no answer isn't contact,
    // and marking it as such would make you skip a business you never spoke
    // to. Status only moves once someone actually responds.
    bar.appendChild(mark("not_interested", "✕ Not interested"));
    bar.appendChild(mark("callback", "↻ Call back"));
    bar.appendChild(mark("booked", "📅 Demo booked"));

    place_insert(host, before, bar);
  }

  /** Warm the cache for whatever is on screen, then draw. */
  async function refresh() {
    const place = readPanel();
    if (!place || !place.key) { render(); return; }
    if (!cache.has(place.key)) {
      const res = await new Promise((resolve) =>
        chrome.runtime.sendMessage({ type: "getContacted", phones: [place.key] }, resolve)
      );
      const rec = res && res.contacts ? res.contacts[place.key] : null;
      cache.set(place.key, rec || {});
    }
    render();
  }

  // Maps is a single-page app — the panel swaps without a navigation, so watch
  // the DOM rather than the URL. Debounced: Maps mutates constantly.
  let timer = null;
  const observer = new MutationObserver(() => {
    clearTimeout(timer);
    timer = setTimeout(refresh, 450);
  });
  observer.observe(document.body, { childList: true, subtree: true });
  setTimeout(refresh, 1200);
})();
