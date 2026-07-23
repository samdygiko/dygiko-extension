# Kojo Builds — Add to CRM (Chrome extension)

Adds a small **+ Lead** / **+ Lead & dial** pill to every business tile on Google search and Google Maps. One click → lead in CRM → JustCall dialler queued.

## What it does

There are two ways to use it:

**Inline button (recommended)** — when you search Google for a business type (e.g. *barbers near me*) every result tile gets two small pills in the top-right corner:

- **+ Lead** — files the business as a lead in the CRM.
- **+ Lead & dial** — files the lead *and* pops the JustCall dialler with the number queued, ready to call.

No need to click into the business first. Works on the Places tab, the local pack, the Maps panel and the right-hand Knowledge Panel.

**Toolbar popup** — click the **K** icon in the toolbar to open a popup with editable fields. Useful when the inline button can't auto-read the page, or when you want to tweak details before saving.

## Install (unpacked, while in dev)

1. Open Chrome → paste `chrome://extensions` in the address bar.
2. Toggle **Developer mode** on (top-right).
3. Click **Load unpacked** → choose this folder (`~/Desktop/kojo-builds-extension`).
4. You should see a "Kojo Builds — Add to CRM" card appear with the blue **K** icon.

### Can't see the icon in the toolbar?
That's normal — Chrome hides new extension icons behind the puzzle-piece. Click the puzzle icon to the right of the address bar, find **Kojo Builds — Add to CRM**, and click the little pin to keep it pinned.

## Updating after a code change

Pull the latest, then on `chrome://extensions` click the small **↻** refresh icon on the Kojo Builds card. No reinstall. Refresh any open Google tab afterwards so the new content script kicks in.

## How auto-dial works

The inline pill (or popup) opens a deep-link:

```
https://kojobuilds.com/crm?tab=Leads&addLead=1&businessName=…&phone=…&address=…&autoDial=1
```

The CRM picks up the params, opens the Add Lead modal pre-filled, and the **Save & dial** button creates the lead in Firestore and fires the JustCall dialler with the number. Every dial bumps that lead's `callCount`.

## Files

| File              | Purpose                                                 |
|-------------------|---------------------------------------------------------|
| `manifest.json`   | Chrome MV3 manifest                                     |
| `inline.js`       | Content script — injects + Lead / + Lead & dial pills onto Google business tiles |
| `popup.html/.css/.js` | Toolbar popup (manual entry / overrides)            |
| `scraper.js`      | Single-business scraper (used by the popup)             |
| `background.js`   | Service worker — routes lead URLs to the CRM tab        |
| `icons/`          | 16 / 48 / 128 px PNG icons                              |

No third-party JS, no tracking, no build step.
