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
            // null means "leave the status alone" — used when saving a note.
            ...(status ? { status } : {}),
            brand: BRAND,
            ...extra,
          },
        },
        (res) => resolve(res)
      );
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
    input.addEventListener("focus", () => { input.style.borderColor = "#7aa800"; });

    let saved = input.value;
    const save = async () => {
      const val = input.value.trim();
      if (val === saved) return;
      input.style.borderColor = "#d6e0f0";
      const res = await send(place, null, { notes: val });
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
  function callButton(place) {
    const a = document.createElement("a");
    a.href = "tel:" + place.phone.replace(/\s+/g, "");
    a.textContent = "\u260E Call";
    a.style.cssText =
      "padding:7px 12px;border-radius:8px;border:1px solid #1f3a3466;background:#1f3a3414;" +
      "color:#1f3a34;font-size:12px;font-weight:600;cursor:pointer;font-family:inherit;" +
      "text-decoration:none;display:inline-block;";
    a.addEventListener("click", (e) => e.stopPropagation());
    return a;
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

    wrap.append(label, date, time, ok, no);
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
    bar.style.cssText =
      `position:fixed;left:${col.left}px;bottom:14px;width:${col.width}px;` +
      "display:flex;gap:7px;align-items:center;flex-wrap:wrap;padding:10px 12px;" +
      "background:#ffffff;border:1px solid #d6e0f0;border-radius:12px;" +
      "box-shadow:0 6px 20px rgba(11,27,59,0.16);font-family:Roboto,Arial,sans-serif;" +
      "box-sizing:border-box;z-index:2147483000;";

    const title = document.createElement("span");
    title.textContent = place.name;
    title.style.cssText =
      "font-size:13px;font-weight:700;color:#0b1b3b;margin-right:2px;max-width:190px;" +
      "overflow:hidden;text-overflow:ellipsis;white-space:nowrap;";
    bar.appendChild(title);

    if (!place.key) {
      bar.appendChild(chip("No phone listed", "#7c89a3"));
      document.body.appendChild(bar);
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

    const commit = async (status, extra, fail) => {
      const res = await send(place, status, extra);
      if (res && res.ok) {
        // A booked demo should exist as a lead in the CRM, not only as a
        // status on the shared registry.
        if (status === "booked") {
          chrome.runtime.sendMessage({
            type: "addLead",
            lead: {
              businessName: place.name,
              phone: place.phone,
              address: place.address,
              bookingDateTime: extra.bookingDateTime || "",
              notes: "Demo booked from Google Maps",
            },
          });
        }
        cache.set(place.key, { ...(cache.get(place.key) || {}), status, brand: BRAND, ...extra });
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
    bar.appendChild(callButton(place));
    bar.appendChild(mark("not_interested", "✕ Not interested"));
    bar.appendChild(mark("booked", "📅 Demo booked"));
    bar.appendChild(noteField(place, known));

    document.body.appendChild(bar);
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
