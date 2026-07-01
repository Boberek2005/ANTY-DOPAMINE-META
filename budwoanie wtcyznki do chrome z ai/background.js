/*
  background.js — service worker wtyczki.

  Sluzy do dwoch rzeczy:
   1. Ustawiania domyslnego stanu przy pierwszej instalacji.
   2. Obslugi alarmu "wlacz wtyczke z powrotem za X minut".

  Service worker w MV3 jest BUDZONY tylko gdy cos sie dzieje (event), a nie chodzi caly czas.
  Dlatego uzywamy chrome.alarms — to wbudowany mechanizm Chrome ktory budzi nas o czasie.
*/

// Mozg systemu rozwoju (Solo Leveling) — Progress.compute z drzewka rozwoju
importScripts("progress.js");

const STORAGE_KEY = "astaState";
const STATS_KEY = "astaStats";
const STUDY_KEY = "astaStudy";
const FOCUS_KEY = "astaFocusMode";
const TABS_KEY = "astaStudyTabs";  // ["url1", "url2", "url3"]
const ALARM_NAME = "astaReenableAlarm";
const STUDY_HEARTBEAT_ALARM = "astaStudyHeartbeat";

// ====== POMODORO (state machine w service workerze) ======
// Pomodoro zyje w background — popup i system.html sa tylko widokami.
// Dzieki temu timer leci niezaleznie od tego ktore karty sa otwarte.

const POMO_ALARM = "astaPomoPhaseEnd";
const POMO_KEY = "astaPomoSnapshot";
const POMO_FOCUS_MIN = 45;
const POMO_BREAK_MIN = 10;

// ====== AKUMULATOR CZASU NAUKI (nigdy nie cofa) ======
// Sumuje RZECZYWISTY czas biegu focusu w biezacej sesji. Kazde przejscie
// (pauza/przerwa/wymus przerwe/reset/koniec) najpierw ZRZUCA aktualny bieg
// do akumulatora — dzieki temu partial nigdy nie ginie.
const SESSION_FOCUS_MS_KEY = "astaSessionFocusMs";   // suma ms focusu (rosnie)
const FOCUS_SINCE_KEY = "astaFocusRunningSince";     // ts startu biezacego biegu (lub null)

// Focus zaczyna biec — ustaw znacznik startu (bez dodawania)
async function focusStart() {
  await chrome.storage.local.set({ [FOCUS_SINCE_KEY]: Date.now() });
}

// Zrzuc czas biezacego biegu do akumulatora i zatrzymaj liczenie
async function focusFlush() {
  const r = await chrome.storage.local.get([SESSION_FOCUS_MS_KEY, FOCUS_SINCE_KEY]);
  let accum = Number(r[SESSION_FOCUS_MS_KEY]) || 0;
  const since = r[FOCUS_SINCE_KEY] || null;
  if (since) accum += Math.max(0, Date.now() - since);
  await chrome.storage.local.set({ [SESSION_FOCUS_MS_KEY]: accum, [FOCUS_SINCE_KEY]: null });
}

// Wyzeruj akumulator (nowa sesja)
async function focusResetAccumulator() {
  await chrome.storage.local.set({ [SESSION_FOCUS_MS_KEY]: 0, [FOCUS_SINCE_KEY]: null });
}

// Aktualne minuty nauki sesji = akumulator + biezacy bieg (jesli focus leci).
// PODLOGA: nigdy mniej niz ukonczone cykle × 45 — zabezpieczenie migracji
// (sesja sprzed tej wersji ma akumulator 0) i gwarancja ze ukonczony cykl
// (45 min) nigdy nie ginie. max() nie dubluje — bierze wieksza wartosc.
async function getSessionFocusMin() {
  const r = await chrome.storage.local.get([SESSION_FOCUS_MS_KEY, FOCUS_SINCE_KEY, SESSION_CYCLES_KEY]);
  let ms = Number(r[SESSION_FOCUS_MS_KEY]) || 0;
  const since = r[FOCUS_SINCE_KEY] || null;
  if (since) ms += Math.max(0, Date.now() - since);
  const fromAccum = ms / 60000;
  const fromCycles = (Number(r[SESSION_CYCLES_KEY]) || 0) * 45;
  return Math.round(Math.max(fromAccum, fromCycles) * 10) / 10;
}

function emptyPomoState() {
  return {
    phase: "focus",
    durationMs: POMO_FOCUS_MIN * 60000,
    baseRemainingMs: POMO_FOCUS_MIN * 60000,
    startedAt: null,        // gdy null = zapauzowany lub gotowy do startu
    awaitingNext: false,    // gdy true = faza zakonczona, user musi recznie kliknac START
    cycles: 0,
    cyclesDate: todayKey(), // dzien do ktorego naliczone sa cykle (reset o polnocy)
    savedAt: Date.now()
  };
}

async function getPomo() {
  const res = await chrome.storage.local.get([POMO_KEY]);
  let s = res[POMO_KEY];
  if (!s) return emptyPomoState();
  // Day-aware cykle: jesli zapisany dzien != dzisiaj → wyzeruj licznik cykli.
  // Dzieki temu "CYKLE: X" w nowym dniu startuje od 0, nie ciagnie z wczoraj.
  const today = todayKey();
  if (s.cyclesDate !== today) {
    s.cycles = 0;
    s.cyclesDate = today;
    await chrome.storage.local.set({ [POMO_KEY]: s });
  }
  return s;
}

async function savePomo(state) {
  state.savedAt = Date.now();
  await chrome.storage.local.set({ [POMO_KEY]: state });
}

async function pomoStart() {
  const s = await getPomo();

  // Jesli czeka na klik → przejdz do nastepnej fazy
  if (s.awaitingNext) {
    s.awaitingNext = false;
    if (s.phase === "focus") {
      s.phase = "break";
      s.durationMs = POMO_BREAK_MIN * 60000;
    } else {
      s.phase = "focus";
      s.durationMs = POMO_FOCUS_MIN * 60000;
    }
    s.baseRemainingMs = s.durationMs;
  }

  // Juz biegnie?
  if (s.startedAt !== null) return;

  s.startedAt = Date.now();

  // Wlacz tryb nauki w tle gdy startujemy focus (idempotentne)
  if (s.phase === "focus") {
    const study = await readStudy();
    if (!study.active) {
      study.active = true;
      study.sessionStart = Date.now();
      study.log = [];
      await writeStudy(study);
      await chrome.storage.local.set({ [FOCUS_KEY]: true, [SESSION_CYCLES_KEY]: 0 });
      await focusResetAccumulator();
    }
    // Focus zaczyna biec → start liczenia akumulatora
    await focusStart();
  }

  // Zaplanuj koniec fazy
  await chrome.alarms.clear(POMO_ALARM);
  await chrome.alarms.create(POMO_ALARM, { when: s.startedAt + s.baseRemainingMs });

  await savePomo(s);
}

async function pomoPause() {
  const s = await getPomo();
  if (s.startedAt === null) return;
  const elapsed = Date.now() - s.startedAt;
  s.baseRemainingMs = Math.max(0, s.baseRemainingMs - elapsed);
  s.startedAt = null;
  await chrome.alarms.clear(POMO_ALARM);
  await savePomo(s);
  // Zrzuc czas focusu do akumulatora (nic nie ginie) + zapis na zywo
  if (s.phase === "focus") { try { await focusFlush(); } catch (_) {} }
  try { await commitLiveSession(); } catch (_) {}
}

// "Lecę dalej bez przerwy" — po ukonczonym focusie (awaitingNext) pomija przerwe
// i od razu startuje kolejne 45 min focusu. Cykle zachowane. Dlugie sesje liczone.
async function pomoContinue() {
  const s = await getPomo();
  await chrome.alarms.clear(POMO_ALARM);
  s.phase = "focus";
  s.durationMs = POMO_FOCUS_MIN * 60000;
  s.baseRemainingMs = POMO_FOCUS_MIN * 60000;
  s.awaitingNext = false;
  s.startedAt = Date.now();
  // Tryb nauki ma byc on (idempotentne)
  const study = await readStudy();
  if (!study.active) {
    study.active = true;
    study.sessionStart = Date.now();
    study.log = [];
    await writeStudy(study);
    await chrome.storage.local.set({ [FOCUS_KEY]: true, [SESSION_CYCLES_KEY]: 0 });
    await focusResetAccumulator();
  }
  // Focus zaczyna biec → start liczenia akumulatora
  await focusStart();
  await chrome.alarms.create(POMO_ALARM, { when: s.startedAt + s.baseRemainingMs });
  await savePomo(s);
  try { await commitLiveSession(); } catch (_) {}
}

async function pomoReset() {
  // Zrzuc czas focusu — reset NIE kasuje juz przepracowanego czasu
  try { await focusFlush(); } catch (_) {}
  await chrome.alarms.clear(POMO_ALARM);
  const existing = await getPomo();
  const s = emptyPomoState();
  s.cycles = existing.cycles; // zachowaj licznik cykli bieżącej sesji
  await savePomo(s);
}

async function pomoForceBreak() {
  // NAJPIERW zrzuc niedokonczony focus do akumulatora — zeby partial NIE zginal
  try { await focusFlush(); } catch (_) {}
  await chrome.alarms.clear(POMO_ALARM);
  const existing = await getPomo();
  const s = emptyPomoState();
  s.phase = "break";
  s.durationMs = POMO_BREAK_MIN * 60000;
  s.baseRemainingMs = POMO_BREAK_MIN * 60000;
  s.startedAt = Date.now();
  s.cycles = existing.cycles; // nie liczy jako cykl
  // UWAGA: to przerwa, NIE focus — akumulator nie liczy (focusFlush juz zrobiony wyzej)
  await chrome.alarms.create(POMO_ALARM, { when: s.startedAt + s.baseRemainingMs });
  await savePomo(s);
  try { await commitLiveSession(); } catch (_) {}
}

async function pomoCompletePhase() {
  const s = await getPomo();
  await chrome.alarms.clear(POMO_ALARM);
  const wasFocus = s.phase === "focus";

  // Focus dobiegl do konca → zrzuc pelny czas bloku (45 min) do akumulatora
  if (wasFocus) { try { await focusFlush(); } catch (_) {} }

  s.startedAt = null;
  s.baseRemainingMs = 0;
  s.awaitingNext = true;

  let notifTitle, notifBody;
  if (wasFocus) {
    s.cycles++;
    // Zaktualizuj tez astaSessionCycles dla bonusu w progress.js
    const cycRes = await chrome.storage.local.get([SESSION_CYCLES_KEY]);
    const sessionCycles = (Number(cycRes[SESSION_CYCLES_KEY]) || 0) + 1;
    await chrome.storage.local.set({ [SESSION_CYCLES_KEY]: sessionCycles });
    notifTitle = "⏸ 45 min minęło — cykl zaliczony";
    notifBody = "Start przerwy ALBO 'Lecę dalej' żeby kontynuować naukę";
  } else {
    notifTitle = "▶ Przerwa skończona";
    notifBody = "Klik START żeby wrócić do nauki";
  }

  await savePomo(s);

  // Zapisz postep sesji na zywo — ukonczony cykl trafia trwale do historii OD RAZU
  try { await commitLiveSession(); } catch (_) {}

  // OS notification (z dźwiękiem domyślnym Chrome)
  try {
    chrome.notifications.create("astaPomo-" + Date.now(), {
      type: "basic",
      iconUrl: chrome.runtime.getURL("icons/icon128.png"),
      title: notifTitle,
      message: notifBody,
      priority: 2,
      requireInteraction: true
    });
  } catch (_) {}
}

// Klucze systemu rozwoju
const QUESTS_KEY = "astaQuests";              // [{id,text,subject,reward,done,createdAt}]
const SESSION_PICK_KEY = "astaSessionPick";   // string[] - przedmioty wybrane do biezacej sesji
const SESSION_CYCLES_KEY = "astaSessionCycles"; // number - cykle Pomodoro 45/10 zaliczone w biezacej sesji
const SUBJECTS_KEY = "astaSubjects";          // string[] - lista nazw przedmiotow (organicznie rosnie)

// ====== HELPER: KONIEC AKTYWNEJ SESJI ======
// Uzywane przez windows.onRemoved, heartbeat alarm, onStartup.

// ZAPIS NA ZYWO: tworzy/aktualizuje OTWARTY wpis aktywnej sesji w historii.
// Wywolywane co minute (heartbeat), po ukonczeniu cyklu i przy pauzie.
// focusMin bierze sie z AKUMULATORA (getSessionFocusMin) — nigdy nie cofa.
async function commitLiveSession() {
  const s = await readStudy();
  if (!s.active || !s.sessionStart) return;
  const meta = await chrome.storage.local.get([SESSION_PICK_KEY, SESSION_CYCLES_KEY]);
  const subjects = Array.isArray(meta[SESSION_PICK_KEY]) ? meta[SESSION_PICK_KEY].slice() : [];
  const cycles = Number(meta[SESSION_CYCLES_KEY]) || 0;
  const focusMin = await getSessionFocusMin();

  let entry = s.history.find(h => h.open);
  if (!entry) {
    entry = { start: s.sessionStart, end: Date.now(), log: s.log.slice(), subjects, cycles, focusMin, open: true };
    s.history.unshift(entry);
  } else {
    entry.start = s.sessionStart;
    entry.end = Date.now();
    entry.subjects = subjects;
    entry.cycles = cycles;
    entry.focusMin = focusMin;
    entry.log = s.log.slice();
  }
  if (s.history.length > 500) s.history = s.history.slice(0, 500);
  await writeStudy(s);
}

async function endActiveStudySession() {
  const s = await readStudy();
  if (!s.active || !s.sessionStart) return false;
  // Zrzuc ostatni bieg focusu do akumulatora zanim policzymy finalny czas
  try { await focusFlush(); } catch (_) {}
  const meta = await chrome.storage.local.get([SESSION_PICK_KEY, SESSION_CYCLES_KEY]);
  const subjects = Array.isArray(meta[SESSION_PICK_KEY]) ? meta[SESSION_PICK_KEY].slice() : [];
  const cycles = Number(meta[SESSION_CYCLES_KEY]) || 0;
  const focusMin = await getSessionFocusMin();

  // Sfinalizuj OTWARTY wpis (zamiast tworzyc nowy — bo na zywo juz istnieje)
  let entry = s.history.find(h => h.open);
  if (entry) {
    entry.end = Date.now();
    entry.subjects = subjects;
    entry.cycles = cycles;
    entry.focusMin = focusMin;
    entry.log = s.log.slice();
    delete entry.open;
  } else {
    // Brak otwartego wpisu (np. stara sesja sprzed tej wersji) — utworz finalny
    s.history.unshift({ start: s.sessionStart, end: Date.now(), log: s.log.slice(), subjects, cycles, focusMin });
  }
  if (s.history.length > 500) s.history = s.history.slice(0, 500);
  s.active = false;
  s.sessionStart = null;
  s.log = [];
  await writeStudy(s);
  await chrome.storage.local.set({ [FOCUS_KEY]: false });
  try { await pomoReset(); } catch (_) {}
  return true;
}

// ====== HELPER: WLACZ TRYB NAUKI + OTWORZ ZAPISANE KARTY + START POMODORO ======
// Uzywane zarowno przy "Tak, lecimy" z promptu, jak i przy manualnym toggle
// w popupie — zeby zachowanie bylo spojne.
async function enableStudyAndLaunch() {
  const s = await readStudy();
  if (!s.active) {
    s.active = true;
    s.sessionStart = Date.now();
    s.log = [];
    await writeStudy(s);
  }
  await chrome.storage.local.set({
    [FOCUS_KEY]: true,
    [SESSION_CYCLES_KEY]: 0,
    // Flaga auto-startu Pomodoro — system.js POMO.init() ja sprawdza i odpala timer 45 min
    astaPomodoroAutoStart: true
  });
  await focusResetAccumulator();  // nowa sesja → zeruj akumulator czasu
  await commitLiveSession();  // utworz otwarty wpis sesji od razu

  // Otworz system.html (lub przelacz na istniejaca karte z nim).
  // NIE reloadujemy istniejacej karty — POMO.init() i storage.onChanged
  // w system.js zlapia flage astaPomodoroAutoStart bez restartowania timera.
  try {
    const sysUrl = chrome.runtime.getURL("system.html");
    const tabs = await chrome.tabs.query({});
    const existing = tabs.find((t) => t.url === sysUrl);
    if (existing) {
      await chrome.tabs.update(existing.id, { active: true });
      if (existing.windowId) {
        await chrome.windows.update(existing.windowId, { focused: true });
      }
    } else {
      await chrome.tabs.create({ url: sysUrl, active: true });
    }
  } catch (_) {}

  // Otworz 3 zdefiniowane karty (Notion, Drive, materialy itp.)
  const res = await chrome.storage.local.get([TABS_KEY]);
  const urls = Array.isArray(res[TABS_KEY]) ? res[TABS_KEY] : [];
  for (const url of urls) {
    if (url && typeof url === "string" && url.trim()) {
      let target = url.trim();
      if (!/^https?:\/\//i.test(target) && !/^chrome/i.test(target)) {
        target = "https://" + target;
      }
      try { chrome.tabs.create({ url: target, active: false }); } catch (_) {}
    }
  }
}

// ====== TRYB UCZENIA SIE ======

function emptyStudy() {
  return {
    active: false,
    sessionStart: null,
    log: [],            // [{ site: "instagram"|"facebook", at: timestamp }]
    history: [],        // ostatnie zakonczone sesje: [{ start, end, log }]
    lastExportAt: null  // timestamp ostatniego pobrania TXT (do przypominacza)
  };
}

async function readStudy() {
  const { [STUDY_KEY]: s } = await chrome.storage.local.get([STUDY_KEY]);
  return s || emptyStudy();
}

async function writeStudy(s) {
  await chrome.storage.local.set({ [STUDY_KEY]: s });
}

function pad2(n) { return String(n).padStart(2, "0"); }

function fmtDateTime(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}  ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

function fmtFileTimestamp(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}_${pad2(d.getHours())}-${pad2(d.getMinutes())}-${pad2(d.getSeconds())}`;
}

function fmtDuration(ms) {
  if (ms < 0) ms = 0;
  const totalSec = Math.floor(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const parts = [];
  if (h) parts.push(`${h}h`);
  if (m) parts.push(`${m}min`);
  parts.push(`${s}s`);
  return parts.join(" ");
}

function fmtShortDuration(ms) {
  if (ms < 0) ms = 0;
  const totalSec = Math.floor(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  if (h) return `${h}h ${m}min`;
  return `${m} min`;
}

function fmtTime(ts) {
  const d = new Date(ts);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

function siteLabel(site) {
  if (site === "instagram") return "Instagram";
  if (site === "facebook") return "Facebook";
  return site;
}

function generateSessionTxt(session) {
  const start = session.start;
  const end = session.end || Date.now();
  const dur = end - start;
  const log = session.log || [];

  const byKind = {};
  for (const e of log) {
    byKind[e.site] = (byKind[e.site] || 0) + 1;
  }

  let avgGapTxt = "—";
  let longestFocusTxt = "—";
  if (log.length >= 2) {
    let totalGap = 0;
    for (let i = 1; i < log.length; i++) totalGap += log[i].at - log[i - 1].at;
    avgGapTxt = fmtShortDuration(totalGap / (log.length - 1));
  }
  if (log.length >= 1) {
    longestFocusTxt = `${fmtShortDuration(log[0].at - start)} (do pierwszego rozproszenia)`;
  } else {
    longestFocusTxt = `${fmtShortDuration(dur)} (zadnych rozproszen — gratulacje)`;
  }

  const lines = [];
  lines.push("===========================================");
  lines.push("   ASTA BLOKUJE SHORTSY - DZIENNIK NAUKI");
  lines.push("===========================================");
  lines.push("");
  lines.push(`START:        ${fmtDateTime(start)}`);
  lines.push(`KONIEC:       ${fmtDateTime(end)}`);
  lines.push(`CZAS TRWANIA: ${fmtDuration(dur)}`);
  lines.push("");
  lines.push("===========================================");
  lines.push("              ROZPROSZENIA");
  lines.push("===========================================");
  lines.push("");
  lines.push(`LACZNIE: ${log.length}`);
  lines.push("");
  for (const e of log) {
    const sinceStart = fmtShortDuration(e.at - start);
    lines.push(`[${fmtTime(e.at)}]  ${siteLabel(e.site).padEnd(12)} (${sinceStart} od startu)`);
  }
  if (log.length === 0) {
    lines.push("  (brak — nikt nie zaklocil skupienia)");
  }
  lines.push("");
  lines.push("===========================================");
  lines.push("              STATYSTYKI");
  lines.push("===========================================");
  lines.push("");
  for (const [k, v] of Object.entries(byKind)) {
    const label = siteLabel(k);
    const word = v === 1 ? "wejscie" : "wejscia";
    lines.push(`${label.padEnd(12)} ${v} ${word}`);
  }
  if (Object.keys(byKind).length === 0) {
    lines.push("  (brak)");
  }
  lines.push("");
  lines.push(`Sredni czas miedzy rozproszeniami: ${avgGapTxt}`);
  lines.push(`Najdluzszy okres skupienia: ${longestFocusTxt}`);
  lines.push("");
  lines.push("===========================================");
  lines.push("       MIEJSCE NA TWOJE NOTATKI");
  lines.push("===========================================");
  lines.push("");
  lines.push("[ wpisz tutaj wnioski na koniec miesiaca ]");
  lines.push("");
  return lines.join("\r\n");
}

async function saveSessionToTxt(session) {
  const txt = generateSessionTxt(session);
  // Konwersja na data URL (UTF-8 -> base64)
  const utf8 = unescape(encodeURIComponent(txt));
  let b64 = "";
  try { b64 = btoa(utf8); } catch (_) { b64 = ""; }
  const dataUrl = "data:text/plain;charset=utf-8;base64," + b64;
  const filename = `asta-uczenie/sesja-${fmtFileTimestamp(session.start)}.txt`;

  return new Promise((resolve) => {
    chrome.downloads.download({
      url: dataUrl,
      filename,
      saveAs: false,
      conflictAction: "uniquify"
    }, (downloadId) => {
      resolve({ ok: !!downloadId, downloadId, filename });
    });
  });
}

// ====== POMOCNICZE: STATYSTYKI ======

function todayKey() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function emptyStats() {
  return {
    dateKey: todayKey(),
    today: { watched: 0, blocked: 0 },
    total: { watched: 0, blocked: 0 }
  };
}

async function readStats() {
  const { [STATS_KEY]: stats } = await chrome.storage.local.get([STATS_KEY]);
  let s = stats || emptyStats();
  // Reset dziennego licznika jesli zmienil sie dzien
  const today = todayKey();
  if (s.dateKey !== today) {
    s.dateKey = today;
    s.today = { watched: 0, blocked: 0 };
    await chrome.storage.local.set({ [STATS_KEY]: s });
  }
  return s;
}

async function bumpStat(kind) {
  if (kind !== "watched" && kind !== "blocked") return null;
  const s = await readStats();
  s.today[kind] = (s.today[kind] || 0) + 1;
  s.total[kind] = (s.total[kind] || 0) + 1;
  await chrome.storage.local.set({ [STATS_KEY]: s });
  return s;
}

// ====== KONIEC SESJI PRZY ZAMKNIECIU PRZEGLADARKI ======
// Gdy zamknie sie OSTATNIE normalne okno — konczymy aktywna sesje nauki.

chrome.windows.onRemoved.addListener(async (windowId) => {
  try {
    const wins = await chrome.windows.getAll({ windowTypes: ["normal"] });
    if (wins.length > 0) return;
    // Brak normalnych okien — zakoncz sesje (jesli aktywna)
    await endActiveStudySession();
  } catch (_) {}
});

// ====== START PRZEGLADARKI: PROMPT "UCZYMY SIE?" ======
// Maly popup w lewym gornym rogu, 20 sek auto-zamkniecie.

chrome.runtime.onStartup.addListener(() => {
  // Maly delay zeby przegladarka byla w pelni zainicjowana
  setTimeout(() => {
    chrome.windows.create({
      url: chrome.runtime.getURL("startup-prompt.html"),
      type: "popup",
      width: 280,
      height: 140,
      top: 60,
      left: 20,
      focused: true
    }).catch(() => {});
  }, 800);
});

// Awaryjne: jesli wlasnie zainstalowano lub odswiezono wtyczke + nie ma
// aktywnej sesji, sprzatamy zapomniany stan.
chrome.runtime.onStartup.addListener(async () => {
  try { await endActiveStudySession(); } catch (_) {}
  try {
    // Upewnij sie ze heartbeat alarm jest ustawiony (na wypadek czyszczenia)
    await chrome.alarms.create(STUDY_HEARTBEAT_ALARM, { periodInMinutes: 1 });
  } catch (_) {}
});

// ====== INSTALACJA ======

chrome.runtime.onInstalled.addListener(async () => {
  const existing = await chrome.storage.local.get([STORAGE_KEY, STATS_KEY]);
  if (!existing[STORAGE_KEY]) {
    // Domyslnie wtyczka jest WLACZONA
    await chrome.storage.local.set({
      [STORAGE_KEY]: { enabled: true, disabledUntil: null }
    });
  }
  if (!existing[STATS_KEY]) {
    await chrome.storage.local.set({ [STATS_KEY]: emptyStats() });
  }
  // Heartbeat alarm sprawdzajacy czy Brave nie zostal zamkniety
  try {
    await chrome.alarms.create(STUDY_HEARTBEAT_ALARM, { periodInMinutes: 1 });
  } catch (_) {}
});

// ====== ALARM "WLACZ Z POWROTEM" ======

chrome.alarms.onAlarm.addListener(async (alarm) => {
  // Pomodoro — koniec fazy (focus → awaitingNext break, lub break → awaitingNext focus)
  if (alarm.name === POMO_ALARM) {
    await pomoCompletePhase();
    return;
  }

  // Heartbeat: co 1 min sprawdz czy Brave ma jakies okna. Jak nie ma —
  // konczymy aktywna sesje. To backup dla windows.onRemoved ktory w MV3
  // bywa zabity przed dokonczeniem listenera.
  if (alarm.name === STUDY_HEARTBEAT_ALARM) {
    try {
      // Normalizuj cykle Pomodoro — jesli minela polnoc, getPomo wyzeruje
      // licznik i zapisze (storage onChanged odswiezy otwarte widoki).
      await getPomo();
    } catch (_) {}
    try {
      const s = await readStudy();
      if (!s.active) return;
      const wins = await chrome.windows.getAll({ windowTypes: ["normal"] });
      if (wins.length === 0) {
        await endActiveStudySession();
      } else {
        // Sesja trwa → zapisz jej postep na zywo (co minute trwale w historii)
        await commitLiveSession();
      }
    } catch (_) {}
    return;
  }

  // Wylaczanie tymczasowe (timer "Wylacz na X minut")
  if (alarm.name === ALARM_NAME) {
    const { [STORAGE_KEY]: state } = await chrome.storage.local.get([STORAGE_KEY]);
    if (!state) return;
    await chrome.storage.local.set({
      [STORAGE_KEY]: { enabled: true, disabledUntil: null }
    });
  }
});

// ====== KOMUNIKATY Z POPUPA ======

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    if (msg?.type === "DISABLE_FOR_MINUTES") {
      const minutes = Number(msg.minutes);
      if (!Number.isFinite(minutes) || minutes <= 0) {
        sendResponse({ ok: false, error: "Niepoprawna liczba minut" });
        return;
      }
      const until = Date.now() + minutes * 60_000;
      await chrome.storage.local.set({
        [STORAGE_KEY]: { enabled: false, disabledUntil: until }
      });
      // Ustaw alarm na ten konkretny czas
      await chrome.alarms.clear(ALARM_NAME);
      await chrome.alarms.create(ALARM_NAME, { when: until });
      sendResponse({ ok: true, until });
      return;
    }

    if (msg?.type === "DISABLE_PERMANENT") {
      await chrome.alarms.clear(ALARM_NAME);
      await chrome.storage.local.set({
        [STORAGE_KEY]: { enabled: false, disabledUntil: null }
      });
      sendResponse({ ok: true });
      return;
    }

    if (msg?.type === "ENABLE") {
      await chrome.alarms.clear(ALARM_NAME);
      await chrome.storage.local.set({
        [STORAGE_KEY]: { enabled: true, disabledUntil: null }
      });
      sendResponse({ ok: true });
      return;
    }

    if (msg?.type === "STATS_BUMP") {
      const s = await bumpStat(msg.kind);
      sendResponse({ ok: true, stats: s });
      return;
    }

    if (msg?.type === "STATS_GET") {
      const s = await readStats();
      sendResponse({ ok: true, stats: s });
      return;
    }

    if (msg?.type === "STATS_RESET") {
      await chrome.storage.local.set({ [STATS_KEY]: emptyStats() });
      sendResponse({ ok: true });
      return;
    }

    if (msg?.type === "STUDY_TOGGLE") {
      const s = await readStudy();
      if (!s.active) {
        // Wlaczamy tryb nauki — uzyj wspolnego helpera (focus + karty)
        await enableStudyAndLaunch();
        sendResponse({ ok: true, active: true });
      } else {
        // Wylaczamy — endActiveStudySession finalizuje OTWARTY wpis (bez duplikatu)
        await endActiveStudySession();
        sendResponse({ ok: true, active: false });
      }
      return;
    }

    // Eksport pojedynczej sesji jako TXT — wywolywane manualnie z journal.html
    if (msg?.type === "STUDY_EXPORT_SESSION") {
      const idx = Number(msg.index);
      const s = await readStudy();
      const session = idx === -1 ? { start: s.sessionStart, end: Date.now(), log: s.log } : s.history[idx];
      if (!session) {
        sendResponse({ ok: false, error: "Sesja nie istnieje" });
        return;
      }
      const txt = generateSessionTxt(session);
      // Aktualizuj timestamp ostatniego eksportu — popup uzywa do przypominacza
      s.lastExportAt = Date.now();
      await writeStudy(s);
      sendResponse({ ok: true, txt, filename: `sesja-${fmtFileTimestamp(session.start)}.txt` });
      return;
    }

    // Start trybu nauki z popupu startowego "Uczymy sie?"
    // 1. Wlacza tryb nauki (jesli nie wlaczony)
    // 2. Wlacza focus mode na YT
    // 3. Otwiera 3 karty zdefiniowane w storage
    if (msg?.type === "STUDY_START_FROM_PROMPT") {
      // Wspolny helper: wlacza tryb nauki, focus mode i otwiera 3 karty
      await enableStudyAndLaunch();
      sendResponse({ ok: true });
      return;
    }

    // POMODORO — komendy steruja state machine w service workerze
    if (msg?.type === "POMO_GET") {
      const s = await getPomo();
      sendResponse({ ok: true, snapshot: s });
      return;
    }
    if (msg?.type === "POMO_START") {
      await pomoStart();
      const s = await getPomo();
      sendResponse({ ok: true, snapshot: s });
      return;
    }
    if (msg?.type === "POMO_PAUSE") {
      await pomoPause();
      const s = await getPomo();
      sendResponse({ ok: true, snapshot: s });
      return;
    }
    if (msg?.type === "POMO_RESET") {
      await pomoReset();
      const s = await getPomo();
      sendResponse({ ok: true, snapshot: s });
      return;
    }
    if (msg?.type === "POMO_FORCE_BREAK") {
      await pomoForceBreak();
      const s = await getPomo();
      sendResponse({ ok: true, snapshot: s });
      return;
    }
    if (msg?.type === "POMO_CONTINUE") {
      await pomoContinue();
      const s = await getPomo();
      sendResponse({ ok: true, snapshot: s });
      return;
    }

    // CICHY start trybu nauki — wywolywane gdy uzytkownik klika START
    // w Pomodoro a tryb nauki jest jeszcze wylaczony.
    // NIE otwiera nowych kart, NIE reloaduje system.html, NIE ustawia
    // flagi astaPomodoroAutoStart. Po prostu wlacza w tle.
    if (msg?.type === "STUDY_ENABLE_SILENT") {
      const s = await readStudy();
      if (!s.active) {
        s.active = true;
        s.sessionStart = Date.now();
        s.log = [];
        await writeStudy(s);
        await chrome.storage.local.set({
          [FOCUS_KEY]: true,
          [SESSION_CYCLES_KEY]: 0
        });
        await focusResetAccumulator();  // nowa sesja → zeruj akumulator
        await commitLiveSession();  // otwarty wpis sesji od razu
      }
      sendResponse({ ok: true });
      return;
    }

    // WYLACZENIE trybu nauki — konczy aktywna sesje (zapis do history),
    // zatrzymuje Pomodoro. Po tym IG/FB sa odblokowane (chyba ze feedBlockManual).
    if (msg?.type === "STUDY_DISABLE") {
      await endActiveStudySession();
      await pomoReset();
      sendResponse({ ok: true });
      return;
    }

    // ====== SYSTEM ROZWOJU (Solo Leveling) ======

    // Zwraca gotowca z progress.js: poziomy, kasa, streak, kalendarz, etc.
    if (msg?.type === "PROGRESS_GET") {
      const study = await readStudy();
      try {
        const progress = Progress.compute(study);
        sendResponse({ ok: true, progress });
      } catch (e) {
        sendResponse({ ok: false, error: String(e) });
      }
      return;
    }

    // Questy — CRUD przez storage
    if (msg?.type === "QUESTS_GET") {
      const res = await chrome.storage.local.get([QUESTS_KEY]);
      sendResponse({ ok: true, quests: Array.isArray(res[QUESTS_KEY]) ? res[QUESTS_KEY] : [] });
      return;
    }
    if (msg?.type === "QUESTS_SET") {
      const quests = Array.isArray(msg.quests) ? msg.quests : [];
      await chrome.storage.local.set({ [QUESTS_KEY]: quests });
      sendResponse({ ok: true });
      return;
    }

    // Picker przedmiotow (chipy w Pomodoro) — wybor zapisywany do storage,
    // odczytywany przy konczeniu sesji i dolaczany do finishedSession.subjects
    if (msg?.type === "SESSION_PICK_SET") {
      const pick = Array.isArray(msg.pick) ? msg.pick.map(String) : [];
      await chrome.storage.local.set({ [SESSION_PICK_KEY]: pick });
      sendResponse({ ok: true });
      return;
    }
    if (msg?.type === "SESSION_PICK_GET") {
      const res = await chrome.storage.local.get([SESSION_PICK_KEY]);
      sendResponse({ ok: true, pick: Array.isArray(res[SESSION_PICK_KEY]) ? res[SESSION_PICK_KEY] : [] });
      return;
    }

    // Cykl Pomodoro zaliczony — inkrementuje licznik dla biezacej sesji.
    // Wywolywane przez timer 45/10 po ukonczeniu fazy skupienia.
    if (msg?.type === "SESSION_CYCLE_INC") {
      const res = await chrome.storage.local.get([SESSION_CYCLES_KEY]);
      const next = (Number(res[SESSION_CYCLES_KEY]) || 0) + 1;
      await chrome.storage.local.set({ [SESSION_CYCLES_KEY]: next });
      sendResponse({ ok: true, cycles: next });
      return;
    }

    // Lista przedmiotow — ros nie organicznie z pickera
    if (msg?.type === "SUBJECTS_GET") {
      const res = await chrome.storage.local.get([SUBJECTS_KEY]);
      sendResponse({ ok: true, subjects: Array.isArray(res[SUBJECTS_KEY]) ? res[SUBJECTS_KEY] : [] });
      return;
    }
    if (msg?.type === "SUBJECTS_SET") {
      const list = Array.isArray(msg.subjects) ? msg.subjects.map(String) : [];
      // Dedup case-insensitive
      const seen = new Set();
      const dedup = [];
      for (const name of list) {
        const norm = name.trim();
        const key = norm.toLowerCase();
        if (!norm || seen.has(key)) continue;
        seen.add(key);
        dedup.push(norm);
      }
      await chrome.storage.local.set({ [SUBJECTS_KEY]: dedup });
      sendResponse({ ok: true, subjects: dedup });
      return;
    }

    // ====== KONIEC SYSTEMU ROZWOJU ======

    // Eksport calej historii — z journal.html "Pobierz TXT" przycisk na gorze
    if (msg?.type === "STUDY_MARK_EXPORTED") {
      const s = await readStudy();
      s.lastExportAt = Date.now();
      await writeStudy(s);
      sendResponse({ ok: true });
      return;
    }

    if (msg?.type === "STUDY_LOG_VISIT") {
      const s = await readStudy();
      if (!s.active) {
        // Tryb nauki wylaczony — nic nie logujemy
        sendResponse({ ok: true, logged: false });
        return;
      }
      const site = msg.site; // "instagram" | "facebook"
      if (site !== "instagram" && site !== "facebook") {
        sendResponse({ ok: false, error: "Niepoprawny site" });
        return;
      }
      // Anty-spam: nie loguj tego samego site w odstepie < 30 sek
      const now = Date.now();
      const lastSame = [...s.log].reverse().find(e => e.site === site);
      if (lastSame && now - lastSame.at < 30_000) {
        sendResponse({ ok: true, logged: false, reason: "dedupe" });
        return;
      }
      s.log.push({ site, at: now });
      await writeStudy(s);
      sendResponse({ ok: true, logged: true, count: s.log.length });
      return;
    }

    if (msg?.type === "STUDY_GET") {
      const s = await readStudy();
      sendResponse({ ok: true, study: s });
      return;
    }

    sendResponse({ ok: false, error: "Nieznany typ wiadomosci" });
  })();
  // zwracamy true zeby Chrome wiedzial ze sendResponse bedzie wywolane asynchronicznie
  return true;
});
