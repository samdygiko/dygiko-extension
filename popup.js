// Kojo Builds — Bulk Email popup.
// Sends the follow-up template to one prospect or a whole pasted list, through
// the background worker → kojobuilds.com API → your Zoho. Personalised by trade.

const $ = (id) => document.getElementById(id);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// ── Target trade (shared with nothing else now; stored for convenience) ──────
const tradeInput = $("trade");
const tradeStatus = $("tradeStatus");
chrome.storage.sync.get("kojoTrade", (r) => { tradeInput.value = (r && r.kojoTrade) || "electricians"; });
tradeInput.addEventListener("input", () => {
  const v = tradeInput.value.trim() || "electricians";
  chrome.storage.sync.set({ kojoTrade: v });
  tradeStatus.textContent = "Saved ✓ — " + v;
});
const currentTrade = () => tradeInput.value.trim() || "electricians";

// ── Single send ──────────────────────────────────────────────────────────────
const emailAddr = $("emailAddr");
const sendEmailBtn = $("send-email");
const emailStatus = $("emailStatus");
sendEmailBtn.addEventListener("click", () => {
  const email = (emailAddr.value || "").trim();
  if (!EMAIL_RE.test(email)) { emailStatus.textContent = "Enter a valid email."; return; }
  sendEmailBtn.disabled = true;
  emailStatus.textContent = "Sending…";
  chrome.runtime.sendMessage({ type: "sendFollowup", email, trade: currentTrade() }, (resp) => {
    sendEmailBtn.disabled = false;
    if (resp && resp.ok) { emailStatus.textContent = "✓ Sent to " + email; emailAddr.value = ""; }
    else emailStatus.textContent = (resp && resp.error) || "Couldn't send — try again.";
  });
});

// ── Bulk send ────────────────────────────────────────────────────────────────
const bulkEmails = $("bulkEmails");
const sendBatchBtn = $("send-batch");
const batchStatus = $("batchStatus");
sendBatchBtn.addEventListener("click", () => {
  const dflt = currentTrade();
  const items = bulkEmails.value
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const [email, trade] = l.split(",").map((s) => s.trim());
      return { email, trade: trade || dflt };
    })
    .filter((i) => EMAIL_RE.test(i.email));

  if (!items.length) { batchStatus.textContent = "No valid emails found."; return; }
  sendBatchBtn.disabled = true;
  batchStatus.textContent = `Queuing ${items.length}…`;

  chrome.runtime.sendMessage({ type: "queueBatch", items }, (resp) => {
    sendBatchBtn.disabled = false;
    if (resp && resp.ok) {
      let m = `✓ ${resp.queued} queued for 7am`;
      if (resp.skipped) m += ` · ${resp.skipped} already queued`;
      batchStatus.textContent = m;
      bulkEmails.value = "";
    } else {
      batchStatus.textContent = (resp && resp.error) || "Couldn't queue — try again.";
    }
  });
});
