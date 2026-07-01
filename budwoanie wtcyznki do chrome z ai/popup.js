/* =============================================================================
   popup.js — popup wtyczki z portalem do Systemu rozwoju
   - Mini-radar SVG + LVL → klik otwiera system.html
   - Streak + mini-kalendarz miesiąca
   - 3 kafelki kasy (zarobione, bonus, razem)
   - Tryb nauki jako kafelek-toggle (włącza focus + 3 karty)
   - Wyłącz tymczasowo + dodatkowe filtry YT
   - Tabs config (3 URLs + Messenger URL)
   ============================================================================= */
"use strict";

const STORAGE_KEY = "astaState";
const STUDY_KEY = "astaStudy";
const GRAYSCALE_KEY = "astaGrayscale";
const BLOCKSKIP_KEY = "astaBlockSkip";
const TABS_KEY = "astaStudyTabs";
const STUDY_FB_URL_KEY = "astaStudyMessengerUrl";

const els = {
  statusLine: document.getElementById("status-line"),

  // Radar portal
  radarPortal: document.getElementById("radar-portal"),
  radarSvg: document.getElementById("radar-portal-svg"),
  portalLvl: document.getElementById("portal-lvl"),

  // Streak + mini-cal
  streakNum: document.getElementById("streak-num"),
  miniCal: document.getElementById("mini-cal"),

  // Pomodoro mini-tile
  pomoTile: document.getElementById("pomo-tile"),
  pomoCyclesBadge: document.getElementById("pomo-cycles-badge"),
  pomoPhase: document.getElementById("pomo-phase"),
  pomoTime: document.getElementById("pomo-time"),
  pomoStartBtn: document.getElementById("pomo-start-btn"),
  pomoPauseBtn: document.getElementById("pomo-pause-btn"),
  pomoBreakBtn: document.getElementById("pomo-break-btn"),

  // Blokuj feedy (niezależnie od trybu nauki)
  feedBlockToggle: document.getElementById("feed-block-toggle"),

  // Cash
  cashBase: document.getElementById("cash-base"),
  cashBonus: document.getElementById("cash-bonus"),
  cashTotal: document.getElementById("cash-total"),

  // Extras
  grayscaleToggle: document.getElementById("grayscale-toggle"),
  blockskipToggle: document.getElementById("blockskip-toggle"),

  // Timer
  timerSection: document.getElementById("timer-section"),
  timeSlider: document.getElementById("time-slider"),
  timeDisplay: document.getElementById("time-display"),
  disableTimedBtn: document.getElementById("disable-timed-btn"),
  disableTimeLabel: document.getElementById("disable-time-label"),
  activeTimer: document.getElementById("active-timer"),
  remainingTime: document.getElementById("remaining-time"),
  enableNowBtn: document.getElementById("enable-now-btn"),

  // Dziennik + reminder
  studyJournalBtn: document.getElementById("study-journal-btn"),
  exportReminder: document.getElementById("export-reminder"),
  exportReminderText: document.getElementById("export-reminder-text"),
  exportReminderBtn: document.getElementById("export-reminder-btn"),

  // Status trybu nauki + wyłącznik
  studyStatusBox: document.getElementById("study-status-box"),
  studyStatusDot: document.getElementById("study-status-dot"),
  studyStatusText: document.getElementById("study-status-text"),
  studyDisableBtn: document.getElementById("study-disable-btn"),
  studyStatusHint: document.getElementById("study-status-hint"),

  // Tabs config
  tabUrl1: document.getElementById("tab-url-1"),
  tabUrl2: document.getElementById("tab-url-2"),
  tabUrl3: document.getElementById("tab-url-3"),
  studyMessengerUrl: document.getElementById("study-messenger-url"),
  testPromptBtn: document.getElementById("test-prompt-btn"),
};

// ============ HELPERS ============

function send(type, payload = {}) {
  return new Promise((resolve) => {
    try { chrome.runtime.sendMessage({ type, ...payload }, resolve); }
    catch (e) { resolve({ ok: false, error: String(e) }); }
  });
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[c]);
}

function formatMinutes(min) {
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (h > 0 && m > 0) return `${h} h ${m} min`;
  if (h > 0) return `${h} h`;
  return `${m} min`;
}

function formatRemaining(ms) {
  if (ms <= 0) return "00:00";
  const totalSec = Math.floor(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

// ============ MINI RADAR SVG (kompaktowy, top 5) ============

function renderMiniRadar(subjects) {
  const top = (subjects || []).filter((s) => s.lvl > 0).slice(0, 5);
  if (top.length < 3) {
    els.radarSvg.innerHTML = '<div class="empty">◇</div>';
    return;
  }

  const size = 92;
  const cx = size / 2;
  const cy = size / 2;
  const R = size / 2 - 8;
  const n = top.length;
  const maxLvl = Math.max(...top.map((s) => s.lvl), 8);

  const angle = (i) => (-Math.PI / 2) + i * 2 * Math.PI / n;
  const pt = (i, r) => [
    cx + Math.cos(angle(i)) * R * r,
    cy + Math.sin(angle(i)) * R * r
  ];

  const polyPoints = (r) => top.map((_, i) => pt(i, r).join(",")).join(" ");
  const dataPoints = top.map((s, i) =>
    pt(i, Math.max(0.1, s.lvl / maxLvl)).join(",")
  ).join(" ");

  const rings = [0.5, 1];
  let svg = `<svg viewBox="0 0 ${size} ${size}">
    <defs>
      <radialGradient id="mfill" cx="50%" cy="50%" r="60%">
        <stop offset="0%" stop-color="#3fc6ff" stop-opacity="0.55"/>
        <stop offset="100%" stop-color="#3fc6ff" stop-opacity="0.15"/>
      </radialGradient>
    </defs>`;
  for (const r of rings) {
    svg += `<polygon points="${polyPoints(r)}" fill="none" stroke="rgba(63,198,255,0.25)" stroke-width="1"/>`;
  }
  for (let i = 0; i < n; i++) {
    const [x, y] = pt(i, 1);
    svg += `<line x1="${cx}" y1="${cy}" x2="${x}" y2="${y}" stroke="rgba(63,198,255,0.15)" stroke-width="0.5"/>`;
  }
  svg += `<polygon points="${dataPoints}" fill="url(#mfill)" stroke="#3fc6ff" stroke-width="1.5" stroke-linejoin="round" style="filter: drop-shadow(0 0 4px #3fc6ff);"/>`;
  svg += `</svg>`;
  els.radarSvg.innerHTML = svg;
}

// ============ MINI KALENDARZ MIESIĄCA ============

function renderMiniCalendar(calendar) {
  if (!calendar || !calendar.length) {
    els.miniCal.innerHTML = "";
    return;
  }
  const today = new Date().getDate();
  // Generuj 7-kolumnowy grid, każdy dzień = mała kropka
  let html = "";
  for (const day of calendar) {
    let cls = "d";
    if (day.done) cls += " done";
    if (day.day === today) cls += " today";
    if (day.day > today) cls += " future";
    html += `<div class="${cls}" title="${day.day}: ${day.minutes} min"></div>`;
  }
  els.miniCal.innerHTML = html;
}

// ============ ODŚWIEŻANIE WSZYSTKIEGO Z PROGRESS_GET ============

async function refreshProgress() {
  const res = await send("PROGRESS_GET");
  if (!res || !res.ok) {
    renderMiniRadar([]);
    renderMiniCalendar([]);
    els.portalLvl.textContent = "0";
    els.streakNum.textContent = "0";
    els.cashBase.textContent = "0";
    els.cashBonus.textContent = "0";
    els.cashTotal.textContent = "0";
    return;
  }
  const p = res.progress;
  renderMiniRadar(p.subjects);
  renderMiniCalendar(p.calendar);
  els.portalLvl.textContent = p.playerLevel || 0;
  els.streakNum.textContent = p.streak || 0;
  els.cashBase.textContent = (p.cash?.base || 0).toLocaleString("pl-PL");
  els.cashBonus.textContent = (p.cash?.bonus || 0).toLocaleString("pl-PL");
  els.cashTotal.textContent = (p.cash?.total || 0).toLocaleString("pl-PL");
}

// ============ STAN WTYCZKI + ODLICZANIE TYMCZASOWE ============

let countdownTimer = null;

async function refreshState() {
  const { [STORAGE_KEY]: state } = await chrome.storage.local.get([STORAGE_KEY]);
  const s = state || { enabled: true, disabledUntil: null };
  const now = Date.now();
  const timed = s.disabledUntil && s.disabledUntil > now;

  if (timed) {
    els.statusLine.textContent = "Wyłączona tymczasowo";
    els.timerSection.style.display = "none";
    els.activeTimer.style.display = "block";
    startCountdown(s.disabledUntil);
  } else {
    els.statusLine.textContent = s.enabled !== false ? "Włączona — Shorts ukryte" : "Wyłączona";
    els.timerSection.style.display = "block";
    els.activeTimer.style.display = "none";
    stopCountdown();
  }
}

function startCountdown(until) {
  stopCountdown();
  const tick = () => {
    const left = until - Date.now();
    els.remainingTime.textContent = formatRemaining(left);
    if (left <= 0) { stopCountdown(); refreshState(); }
  };
  tick();
  countdownTimer = setInterval(tick, 1000);
}

function stopCountdown() {
  if (countdownTimer) { clearInterval(countdownTimer); countdownTimer = null; }
}

// ============ EXPORT REMINDER (zostaje z dotychczasowej logiki) ============

async function refreshStudy() {
  // Export reminder + status box trybu nauki (wyłącznik na dole popupu).
  const { [STUDY_KEY]: study } = await chrome.storage.local.get([STUDY_KEY]);
  const s = study || { active: false, sessionStart: null, history: [] };
  updateExportReminder(s);

  // Status box — pokazuje czy tryb nauki jest aktywny + przycisk wyłączenia
  if (s.active) {
    els.studyStatusBox.classList.add("active");
    els.studyStatusText.textContent = "Tryb nauki AKTYWNY — FB/IG zablokowane";
    els.studyDisableBtn.style.display = "block";
    els.studyStatusHint.textContent = "Klik kończy sesję (zapis do dziennika) i odblokowuje FB/IG.";
  } else {
    els.studyStatusBox.classList.remove("active");
    els.studyStatusText.textContent = "Tryb nauki wyłączony";
    els.studyDisableBtn.style.display = "none";
    els.studyStatusHint.textContent = "IG/FB odblokowane. Tryb włącza się sam przy starcie Pomodoro.";
  }
}

// ============ POMODORO MINI-TILE (snapshot z system.js POMO) ============
// Czyta `astaPomoSnapshot` ze storage. Snapshot jest pisany przez system.js
// na kazdej zmianie stanu Pomodoro. Tick LOKALNIE (setInterval w popupie)
// liczy biezacy remaining z timestamp w snapshocie.

let pomoTickInterval = null;
let pomoSnapshot = null;

async function refreshPomo() {
  // POMO_GET — background normalizuje cykle (reset przy nowym dniu) i persistuje
  const res = await send("POMO_GET");
  pomoSnapshot = (res && res.snapshot) || null;
  renderPomo();

  // Tick co sek tylko gdy timer faktycznie biegnie (startedAt != null && !awaitingNext)
  const isRunning = pomoSnapshot &&
                    pomoSnapshot.startedAt !== null &&
                    !pomoSnapshot.awaitingNext;
  if (isRunning) {
    if (!pomoTickInterval) {
      pomoTickInterval = setInterval(renderPomo, 1000);
    }
  } else {
    if (pomoTickInterval) { clearInterval(pomoTickInterval); pomoTickInterval = null; }
  }
}

function renderPomo() {
  const tile = els.pomoTile;
  if (!pomoSnapshot) {
    // Brak snapshotu — pierwszy raz, pokaz domyslny stan focusa
    els.pomoPhase.textContent = "—";
    els.pomoTime.textContent = "45:00";
    els.pomoCyclesBadge.textContent = "0 cykli";
    tile.classList.remove("active", "break-phase", "awaiting-phase");
    els.pomoStartBtn.disabled = false;
    els.pomoPauseBtn.disabled = true;
    return;
  }

  // Nowy ksztalt snapshotu (z background.js): startedAt + baseRemainingMs
  // Running = ma startedAt i NIE czeka na klik
  const isRunning = pomoSnapshot.startedAt !== null && !pomoSnapshot.awaitingNext;

  // Aktualny remaining liczony tak samo jak w system.js POMO.computeRemaining
  let remaining;
  if (pomoSnapshot.awaitingNext) {
    remaining = 0;
  } else if (pomoSnapshot.startedAt === null) {
    // Pauza — pokazujemy zapisany baseRemainingMs
    remaining = pomoSnapshot.baseRemainingMs;
  } else {
    // Lecimy — odejmujemy elapsed od startedAt
    const elapsed = Date.now() - pomoSnapshot.startedAt;
    remaining = Math.max(0, pomoSnapshot.baseRemainingMs - elapsed);
  }

  const m = Math.floor(remaining / 60000);
  const s = Math.max(0, Math.floor((remaining % 60000) / 1000));
  els.pomoTime.textContent = `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;

  // Cykle
  const cycles = pomoSnapshot.cycles || 0;
  els.pomoCyclesBadge.textContent = `${cycles} ${cycles === 1 ? "cykl" : "cykli"}`;

  // Faza + kolorystyka kafelka
  tile.classList.remove("active", "break-phase", "awaiting-phase");
  if (pomoSnapshot.awaitingNext) {
    const nextLabel = pomoSnapshot.phase === "focus" ? "PRZERWA" : "SKUPIENIE";
    els.pomoPhase.textContent = `GOTOWE → START ${nextLabel}?`;
    tile.classList.add("awaiting-phase");
    els.pomoStartBtn.disabled = false;
    els.pomoPauseBtn.disabled = true;
  } else if (pomoSnapshot.phase === "break") {
    els.pomoPhase.textContent = "PRZERWA";
    if (isRunning) tile.classList.add("break-phase");
    els.pomoStartBtn.disabled = isRunning;
    els.pomoPauseBtn.disabled = !isRunning;
  } else {
    els.pomoPhase.textContent = "SKUPIENIE";
    if (isRunning) tile.classList.add("active");
    els.pomoStartBtn.disabled = isRunning;
    els.pomoPauseBtn.disabled = !isRunning;
  }
}

// ============ FEED BLOCK TOGGLE (niezalezny od trybu nauki) ============
const FEED_BLOCK_KEY = "astaFeedBlockManual";

async function refreshFeedBlock() {
  const res = await chrome.storage.local.get([FEED_BLOCK_KEY]);
  els.feedBlockToggle.checked = !!res[FEED_BLOCK_KEY];
}

function updateExportReminder(s) {
  const hasHistory = (s.history || []).length > 0;
  if (!hasHistory) {
    els.exportReminder.style.display = "none";
    return;
  }
  const lastExportAt = s.lastExportAt || 0;
  const lastSessionEnd = s.history[0]?.end || 0;
  const referenceTime = Math.max(lastExportAt, 0);
  const daysSince = referenceTime > 0
    ? Math.floor((Date.now() - referenceTime) / 86400000)
    : Math.floor((Date.now() - lastSessionEnd) / 86400000);

  els.exportReminder.style.display = "flex";
  els.exportReminder.classList.remove("warning", "alert");

  if (referenceTime === 0) {
    els.exportReminderText.textContent = `📦 ${s.history.length} sesji w historii — pobierz TXT.`;
    els.exportReminder.classList.add("warning");
  } else if (daysSince >= 21) {
    els.exportReminderText.textContent = `🔥 ${daysSince} dni od eksportu!`;
    els.exportReminder.classList.add("alert");
  } else if (daysSince >= 14) {
    els.exportReminderText.textContent = `💾 ${daysSince} dni od eksportu — czas pobrać.`;
    els.exportReminder.classList.add("warning");
  } else {
    els.exportReminderText.textContent = `Ostatni eksport: ${daysSince === 0 ? "dzisiaj" : daysSince + " dni temu"}.`;
  }
}

// ============ EXTRAS (grayscale, blockskip) ============

async function refreshExtras() {
  const res = await chrome.storage.local.get([GRAYSCALE_KEY, BLOCKSKIP_KEY]);
  els.grayscaleToggle.checked = !!res[GRAYSCALE_KEY];
  els.blockskipToggle.checked = !!res[BLOCKSKIP_KEY];
}

// ============ TABS CONFIG ============

async function refreshTabs() {
  const res = await chrome.storage.local.get([TABS_KEY, STUDY_FB_URL_KEY]);
  const tabs = Array.isArray(res[TABS_KEY]) ? res[TABS_KEY] : ["", "", ""];
  els.tabUrl1.value = tabs[0] || "";
  els.tabUrl2.value = tabs[1] || "";
  els.tabUrl3.value = tabs[2] || "";
  els.studyMessengerUrl.value = res[STUDY_FB_URL_KEY] || "";
}

function saveTabs() {
  chrome.storage.local.set({
    [TABS_KEY]: [
      els.tabUrl1.value.trim(),
      els.tabUrl2.value.trim(),
      els.tabUrl3.value.trim()
    ]
  });
}

function saveStudyMessengerUrl() {
  chrome.storage.local.set({
    [STUDY_FB_URL_KEY]: els.studyMessengerUrl.value.trim()
  });
}

// ============ LISTENERY ============

// Radar portal → open system.html
els.radarPortal.addEventListener("click", () => {
  chrome.tabs.create({ url: chrome.runtime.getURL("system.html") });
  window.close();
});

// Slider tymczasowego wyłączenia
els.timeSlider.addEventListener("input", () => {
  const val = Number(els.timeSlider.value);
  const txt = formatMinutes(val);
  els.timeDisplay.textContent = txt;
  els.disableTimeLabel.textContent = txt;
});

els.disableTimedBtn.addEventListener("click", async () => {
  const minutes = Number(els.timeSlider.value);
  await send("DISABLE_FOR_MINUTES", { minutes });
  refreshState();
});

els.enableNowBtn.addEventListener("click", async () => {
  await send("ENABLE");
  refreshState();
});

// Toggle tryb nauki
// ============ POMODORO COMMANDS (popup → background.js) ============
// Pomodoro state machine zyje w background.js. Popup tylko wysyla komendy
// i renderuje snapshot. NIC nie otwiera systemu — timer leci w SW
// niezaleznie od tego czy system.html jest otwarty.

els.pomoStartBtn.addEventListener("click", async () => {
  await send("POMO_START");
  // Snapshot zmieni sie w storage, refreshPomo zlapie i przerysuje
});

els.pomoPauseBtn.addEventListener("click", async () => {
  await send("POMO_PAUSE");
});

els.pomoBreakBtn.addEventListener("click", async () => {
  if (!confirm("Wymusić przerwę 10 min? Bieżący focus zostanie przerwany.")) return;
  await send("POMO_FORCE_BREAK");
});

// ============ FEED BLOCK TOGGLE ============
els.feedBlockToggle.addEventListener("change", () => {
  chrome.storage.local.set({ [FEED_BLOCK_KEY]: els.feedBlockToggle.checked });
});

// Wyłącznik trybu nauki (na dole popupu) — kończy sesję + stopuje Pomodoro
els.studyDisableBtn.addEventListener("click", async () => {
  await send("STUDY_DISABLE");
  refreshStudy();
  refreshPomo();
  setTimeout(refreshProgress, 200);
});

// Extras toggles
els.grayscaleToggle.addEventListener("change", () => {
  chrome.storage.local.set({ [GRAYSCALE_KEY]: els.grayscaleToggle.checked });
});
els.blockskipToggle.addEventListener("change", () => {
  chrome.storage.local.set({ [BLOCKSKIP_KEY]: els.blockskipToggle.checked });
});

// Dziennik
els.studyJournalBtn.addEventListener("click", () => {
  chrome.tabs.create({ url: chrome.runtime.getURL("journal.html") });
});
els.exportReminderBtn.addEventListener("click", () => {
  chrome.tabs.create({ url: chrome.runtime.getURL("journal.html") });
});

// Tabs config — zapis przy blur/Enter
[els.tabUrl1, els.tabUrl2, els.tabUrl3].forEach((input) => {
  input.addEventListener("blur", saveTabs);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { saveTabs(); input.blur(); }
  });
});
els.studyMessengerUrl.addEventListener("blur", saveStudyMessengerUrl);
els.studyMessengerUrl.addEventListener("keydown", (e) => {
  if (e.key === "Enter") { saveStudyMessengerUrl(); els.studyMessengerUrl.blur(); }
});

// Test prompt
els.testPromptBtn.addEventListener("click", () => {
  chrome.windows.create({
    url: chrome.runtime.getURL("startup-prompt.html"),
    type: "popup",
    width: 280, height: 140, top: 60, left: 20,
    focused: true
  }).catch(() => {});
  window.close();
});

// Reaguj na zmiany storage w tle
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes[STORAGE_KEY]) refreshState();
  if (changes[STUDY_KEY]) { refreshStudy(); refreshProgress(); }
  if (changes[GRAYSCALE_KEY] || changes[BLOCKSKIP_KEY]) refreshExtras();
  if (changes.astaPomoSnapshot) refreshPomo();
  if (changes[FEED_BLOCK_KEY]) refreshFeedBlock();
});

// ============ START ============

// Slider początkowy tekst
const initVal = Number(els.timeSlider.value);
const initTxt = formatMinutes(initVal);
els.timeDisplay.textContent = initTxt;
els.disableTimeLabel.textContent = initTxt;

refreshState();
refreshStudy();
refreshExtras();
refreshTabs();
refreshProgress();
refreshPomo();
refreshFeedBlock();
