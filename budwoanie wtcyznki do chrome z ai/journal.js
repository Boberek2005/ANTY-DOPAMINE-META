/*
  journal.js — strona z dziennikiem rozproszen.
  Czyta chrome.storage.local["astaStudy"] i pokazuje:
   - biezaca sesja (jesli aktywna)
   - historie ostatnich 3 zakonczonych sesji
   - przyciski: kopiuj jako tekst, pobierz TXT
*/

const STUDY_KEY = "astaStudy";

const els = {
  statusDot: document.getElementById("status-dot"),
  sessionStatusText: document.getElementById("session-status-text"),
  currentMeta: document.getElementById("current-meta"),
  currentLog: document.getElementById("current-log"),
  historyList: document.getElementById("history-list"),
  copyBtn: document.getElementById("copy-btn"),
  downloadBtn: document.getElementById("download-btn"),
};

function pad2(n) { return String(n).padStart(2, "0"); }

function fmtDateTime(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}  ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

function fmtFileTimestamp(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}_${pad2(d.getHours())}-${pad2(d.getMinutes())}-${pad2(d.getSeconds())}`;
}

function fmtTime(ts) {
  const d = new Date(ts);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

function fmtDuration(ms) {
  if (ms < 0) ms = 0;
  const totalSec = Math.floor(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}h ${m}min ${s}s`;
  return `${m}min ${s}s`;
}

function fmtShortDur(ms) {
  if (ms < 0) ms = 0;
  const totalSec = Math.floor(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  if (h > 0) return `${h}h ${m}min`;
  return `${m} min`;
}

function siteLabel(site) {
  if (site === "instagram") return "Instagram";
  if (site === "facebook") return "Facebook";
  return site;
}

function renderLogEntries(log, start, container) {
  container.innerHTML = "";
  if (!log || log.length === 0) {
    const empty = document.createElement("div");
    empty.className = "log-empty";
    empty.textContent = "Brak rozproszeń — pełne skupienie 🎯";
    container.appendChild(empty);
    return;
  }
  for (const e of log) {
    const row = document.createElement("div");
    row.className = "log-entry";
    row.innerHTML = `
      <div class="log-time">${fmtTime(e.at)}</div>
      <div class="log-site">${siteLabel(e.site)}</div>
      <div class="log-offset">${fmtShortDur(e.at - start)} od startu</div>
    `;
    container.appendChild(row);
  }
}

let lastLoadedStudy = null;
let tickTimer = null;

async function load() {
  const { [STUDY_KEY]: study } = await chrome.storage.local.get([STUDY_KEY]);
  const s = study || { active: false, sessionStart: null, log: [], history: [] };
  lastLoadedStudy = s;

  // Biezaca sesja
  if (s.active && s.sessionStart) {
    els.statusDot.classList.add("active");
    els.sessionStatusText.textContent = "Sesja w toku";

    els.currentMeta.style.display = "flex";
    const dur = Date.now() - s.sessionStart;
    els.currentMeta.innerHTML = `
      <div class="meta-item">
        <div class="meta-label">Start</div>
        <div class="meta-value">${fmtDateTime(s.sessionStart)}</div>
      </div>
      <div class="meta-item">
        <div class="meta-label">Czas trwania</div>
        <div class="meta-value" id="live-duration">${fmtDuration(dur)}</div>
      </div>
      <div class="meta-item">
        <div class="meta-label">Rozproszenia</div>
        <div class="meta-value">${(s.log || []).length}</div>
      </div>
      <button class="btn-secondary export-current-btn">⬇️ Pobierz TXT tej sesji</button>
    `;
    renderLogEntries(s.log || [], s.sessionStart, els.currentLog);
    const expCurrentBtn = els.currentMeta.querySelector(".export-current-btn");
    if (expCurrentBtn) expCurrentBtn.addEventListener("click", () => exportSession(-1));

    // Tick duration
    if (tickTimer) clearInterval(tickTimer);
    tickTimer = setInterval(() => {
      const el = document.getElementById("live-duration");
      if (el && s.sessionStart) el.textContent = fmtDuration(Date.now() - s.sessionStart);
    }, 1000);
  } else {
    els.statusDot.classList.remove("active");
    els.sessionStatusText.textContent = "Brak aktywnej sesji";
    els.currentMeta.innerHTML = `
      <div class="meta-item">
        <div class="meta-label">Status</div>
        <div class="meta-value" style="color:#888;">Tryb nauki wyłączony</div>
      </div>
      <div class="meta-item">
        <div class="meta-label">Jak włączyć?</div>
        <div class="meta-value" style="color:#888;font-size:14px;">Popup wtyczki → "🎓 Włącz tryb nauki"</div>
      </div>
    `;
    els.currentLog.innerHTML = "";
    if (tickTimer) { clearInterval(tickTimer); tickTimer = null; }
  }

  // Historia — pomijamy OTWARTY wpis aktywnej sesji (jest w sekcji bieżącej)
  els.historyList.innerHTML = "";
  const history = (s.history || []).filter(h => !h.open);
  if (history.length === 0) {
    const empty = document.createElement("div");
    empty.className = "log-empty";
    empty.textContent = "Brak zapisanych sesji. Zakończona sesja pojawi się tutaj automatycznie.";
    els.historyList.appendChild(empty);
  } else {
    history.forEach((sess, idx) => {
      const card = document.createElement("div");
      card.className = "history-card";
      const dur = (sess.end || 0) - (sess.start || 0);
      card.innerHTML = `
        <div class="history-card-header">
          <div class="history-card-when">Sesja #${idx + 1} — ${fmtDateTime(sess.start)}</div>
          <div class="history-card-stats">
            ⏱ ${fmtDuration(dur)} · 📍 ${(sess.log || []).length} rozproszeń
            <button class="btn-mini export-history-btn" data-history-index="${idx}">⬇️ Pobierz TXT</button>
          </div>
        </div>
        <div class="log-list" data-history-log="${idx}"></div>
      `;
      els.historyList.appendChild(card);
      const logCont = card.querySelector(`[data-history-log="${idx}"]`);
      renderLogEntries(sess.log || [], sess.start, logCont);
      const expBtn = card.querySelector(`[data-history-index="${idx}"]`);
      if (expBtn) expBtn.addEventListener("click", () => exportSession(idx));
    });
  }
}

// ====== EKSPORT ======

function buildTextSnapshot() {
  if (!lastLoadedStudy) return "";
  const s = lastLoadedStudy;
  const lines = [];
  lines.push("=== ASTA BLOKUJE SHORTSY — DZIENNIK NAUKI ===");
  lines.push("");

  if (s.active && s.sessionStart) {
    lines.push("BIEZACA SESJA");
    lines.push(`Start:        ${fmtDateTime(s.sessionStart)}`);
    lines.push(`Czas trwania: ${fmtDuration(Date.now() - s.sessionStart)}`);
    lines.push(`Rozproszenia: ${(s.log || []).length}`);
    lines.push("");
    for (const e of (s.log || [])) {
      lines.push(`  [${fmtTime(e.at)}]  ${siteLabel(e.site)}  (${fmtShortDur(e.at - s.sessionStart)} od startu)`);
    }
    lines.push("");
  } else {
    lines.push("(Brak aktywnej sesji)");
    lines.push("");
  }

  if ((s.history || []).length > 0) {
    lines.push("=== HISTORIA: OSTATNIE 3 SESJE ===");
    lines.push("");
    s.history.forEach((sess, idx) => {
      lines.push(`-- Sesja #${idx + 1} --`);
      lines.push(`Start:  ${fmtDateTime(sess.start)}`);
      lines.push(`Koniec: ${fmtDateTime(sess.end)}`);
      lines.push(`Czas:   ${fmtDuration((sess.end || 0) - (sess.start || 0))}`);
      lines.push(`Rozproszenia: ${(sess.log || []).length}`);
      for (const e of (sess.log || [])) {
        lines.push(`  [${fmtTime(e.at)}]  ${siteLabel(e.site)}  (${fmtShortDur(e.at - sess.start)} od startu)`);
      }
      lines.push("");
    });
  }
  return lines.join("\r\n");
}

els.copyBtn.addEventListener("click", async () => {
  const txt = buildTextSnapshot();
  try {
    await navigator.clipboard.writeText(txt);
    els.copyBtn.textContent = "✅ Skopiowano!";
    setTimeout(() => { els.copyBtn.textContent = "📋 Skopiuj jako tekst"; }, 1500);
  } catch (_) {
    alert("Nie udalo sie skopiowac — twoja przegladarka zablokowala dostep do schowka.");
  }
});

els.downloadBtn.addEventListener("click", () => {
  const txt = buildTextSnapshot();
  const blob = new Blob([txt], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `dziennik-${fmtFileTimestamp(Date.now())}.txt`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  // Oznacz ze user wlasnie eksportowal — resetuje licznik dni
  try { chrome.runtime.sendMessage({ type: "STUDY_MARK_EXPORTED" }); } catch (_) {}
});

// Pobierz TXT pojedynczej sesji (index = -1 oznacza biezaca sesja)
function exportSession(index) {
  chrome.runtime.sendMessage({ type: "STUDY_EXPORT_SESSION", index }, (res) => {
    if (!res || !res.ok) {
      alert("Nie udalo sie wygenerowac TXT: " + (res?.error || "blad"));
      return;
    }
    const blob = new Blob([res.txt], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = res.filename || `sesja-${fmtFileTimestamp(Date.now())}.txt`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
}

// Reaguj na zmiany storage (np. user wszedl na IG w drugiej karcie)
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes[STUDY_KEY]) load();
});

load();
