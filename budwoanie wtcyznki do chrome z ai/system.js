/* =============================================================================
   system.js — logika strony "Okno statusu" (Solo Leveling)
   Sekcje: Pomodoro, Picker przedmiotów, Karta postaci (radar+staty),
           Quest Board (dzienne zadania), Lista przedmiotów (sort lvl/hours/rust)
   Dane z `Progress.compute(astaStudy)` przez message PROGRESS_GET do background.js
   ============================================================================= */
"use strict";

// ========== HELPER: wiadomosci do background ==========
function send(type, payload = {}) {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage({ type, ...payload }, resolve);
    } catch (e) {
      resolve({ ok: false, error: String(e) });
    }
  });
}

// ========== HELPER: ucieczka HTML ==========
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[c]);
}

// ========== HELPER: poziom -> ranga (do kart + radaru) ==========
// Mapowanie wzieliśmy z `ref-system.jsx` przykładowych danych — luźna progresja.
function levelToRank(lvl) {
  if (lvl >= 10) return "S";
  if (lvl >= 8)  return "A";
  if (lvl >= 6)  return "B";
  if (lvl >= 4)  return "C";
  if (lvl >= 2)  return "D";
  return "E";
}

// =============================================================================
// POMODORO (45 min focus / 10 min break)
// =============================================================================
// POMO jest TYLKO WIDOKIEM. Cala logika state machine zyje w background.js
// (Pomodoro tika nawet bez otwartej karty system.html). Tutaj tylko:
//  - czytamy astaPomoSnapshot ze storage
//  - liczymy aktualny remaining lokalnie z startedAt + baseRemainingMs
//  - renderujemy DOM
//  - klikiniecia wysylaja message POMO_START / POMO_PAUSE / POMO_RESET / POMO_FORCE_BREAK
//  - storage.onChanged wykrywa zakonczenie fazy → audio alert + flash titlu

const POMO = {
  FOCUS_MIN: 45,
  BREAK_MIN: 10,
  WARN_MS: 2 * 60000, // ostatnie 2 min focus → bursztynowy puls

  snapshot: null,
  tickInterval: null,
  els: {},

  init() {
    this.els.phase    = document.getElementById("timer-phase");
    this.els.time     = document.getElementById("timer-time");
    this.els.barFill  = document.getElementById("timer-bar-fill");
    this.els.startBtn = document.getElementById("timer-start");
    this.els.pauseBtn = document.getElementById("timer-pause");
    this.els.resetBtn = document.getElementById("timer-reset");
    this.els.cyclesEl = document.getElementById("pomo-cycles");
    this.els.forceBreakBtn = document.getElementById("timer-force-break");
    this.els.endStudyBtn = document.getElementById("timer-end-study");
    this.els.studyBadge = document.getElementById("pomo-study-badge");
    this.els.continueBtn = document.getElementById("timer-continue");

    this.els.startBtn.addEventListener("click", () => send("POMO_START"));
    this.els.pauseBtn.addEventListener("click", () => send("POMO_PAUSE"));
    this.els.resetBtn.addEventListener("click", () => send("POMO_RESET"));
    this.els.forceBreakBtn.addEventListener("click", () => send("POMO_FORCE_BREAK"));
    this.els.continueBtn.addEventListener("click", () => send("POMO_CONTINUE"));
    this.els.endStudyBtn.addEventListener("click", async () => {
      if (!confirm("Zakończyć tryb nauki na dziś?\nSesja zostanie zapisana, FB/IG odblokowane, Pomodoro zatrzymane.")) return;
      await send("STUDY_DISABLE");
    });

    // Reaguj na zmiane snapshotu (background.js zapisuje na kazdym kroku state machine)
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local") return;
      if (changes.astaPomoSnapshot) {
        this.handleSnapshotChange(
          changes.astaPomoSnapshot.oldValue,
          changes.astaPomoSnapshot.newValue
        );
      }
      if (changes.astaStudy) {
        this.refreshStudyBadge();
      }
    });

    this.refresh();
    this.refreshStudyBadge();
  },

  // Badge "● NAUKA" + przycisk "Koniec nauki" widoczne tylko gdy tryb nauki aktywny
  async refreshStudyBadge() {
    const res = await chrome.storage.local.get(["astaStudy"]);
    const active = !!(res.astaStudy && res.astaStudy.active);
    this.els.studyBadge.style.display = active ? "inline" : "none";
    this.els.endStudyBtn.style.display = active ? "inline-block" : "none";
  },

  async refresh() {
    // POMO_GET zamiast surowego odczytu — background normalizuje cykle
    // (zeruje je jesli zmienil sie dzien) i persistuje, wiec dostajemy swiezy stan.
    const res = await send("POMO_GET");
    this.snapshot = (res && res.snapshot) || null;
    this.render();
    this.scheduleTickIfNeeded();
  },

  handleSnapshotChange(oldVal, newVal) {
    this.snapshot = newVal;

    // Wykryj zakonczenie fazy (awaitingNext: false → true) → audio + title
    if (oldVal && newVal && !oldVal.awaitingNext && newVal.awaitingNext) {
      const text = newVal.phase === "focus"
        ? "⏸ 45 min minęło — klik START żeby zacząć 10 min przerwy"
        : "▶ Przerwa skończona — klik START żeby wrócić do nauki";
      document.title = "⚡ " + text;
      this.playAlert();
    }

    // Gdy uzytkownik kliknal START i wyszedl z awaitingNext → wyczysc title
    if (oldVal && newVal && oldVal.awaitingNext && !newVal.awaitingNext) {
      this.resetTitle();
    }

    this.render();
    this.scheduleTickIfNeeded();
  },

  scheduleTickIfNeeded() {
    const isRunning = this.snapshot &&
                      this.snapshot.startedAt !== null &&
                      !this.snapshot.awaitingNext;
    if (isRunning && !this.tickInterval) {
      this.tickInterval = setInterval(() => this.render(), 250);
    } else if (!isRunning && this.tickInterval) {
      clearInterval(this.tickInterval);
      this.tickInterval = null;
    }
  },

  // Aktualny remaining liczony z snapshotu — synchronizuje sie z popupem
  // (oba widoki licza tak samo, bo state jest w background)
  computeRemaining() {
    if (!this.snapshot) return this.FOCUS_MIN * 60000;
    if (this.snapshot.awaitingNext) return 0;
    if (this.snapshot.startedAt === null) return this.snapshot.baseRemainingMs;
    const elapsed = Date.now() - this.snapshot.startedAt;
    return Math.max(0, this.snapshot.baseRemainingMs - elapsed);
  },

  render() {
    if (!this.snapshot) {
      // Pierwsze otwarcie albo brak danych — pokaz domyslny stan focusa
      this.els.time.textContent = "45:00";
      this.els.phase.textContent = "SKUPIENIE";
      this.els.phase.className = "timer-phase";
      this.els.time.className = "timer-time";
      this.els.barFill.style.width = "0%";
      this.els.cyclesEl.textContent = "CYKLE: 0";
      this.els.startBtn.textContent = "▶ Start";
      this.els.startBtn.disabled = false;
      this.els.pauseBtn.disabled = true;
      this.els.continueBtn.style.display = "none";
      return;
    }

    const s = this.snapshot;
    const remaining = this.computeRemaining();
    const isRunning = s.startedAt !== null && !s.awaitingNext;

    // Czas
    const m = Math.floor(remaining / 60000);
    const sec = Math.max(0, Math.floor((remaining % 60000) / 1000));
    this.els.time.textContent = `${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;

    // Pasek progresu (1 - remaining/duration)
    const pct = s.durationMs > 0
      ? Math.max(0, Math.min(100, (1 - remaining / s.durationMs) * 100))
      : 0;
    this.els.barFill.style.width = pct + "%";

    // Cykle
    this.els.cyclesEl.textContent = `CYKLE: ${s.cycles || 0}`;

    // Faza + kolorystyka
    if (s.awaitingNext) {
      const afterFocus = s.phase === "focus";  // skonczyl sie focus → nastepna przerwa
      const nextPhase = afterFocus ? "PRZERWA" : "SKUPIENIE";
      const nextLabel = afterFocus ? "PRZERWY" : "NAUKI";
      this.els.phase.textContent = `✓ GOTOWE → START ${nextPhase}?`;
      this.els.phase.className = "timer-phase awaiting";
      this.els.time.className = "timer-time awaiting";
      this.els.startBtn.textContent = `▶ Start ${nextLabel}`;
      this.els.startBtn.disabled = false;
      this.els.pauseBtn.disabled = true;
      // "Lecę dalej bez przerwy" — tylko po focusie (pomijamy przerwe → kolejne 45)
      this.els.continueBtn.style.display = afterFocus ? "inline-block" : "none";
    } else {
      this.els.startBtn.textContent = "▶ Start";
      this.els.phase.textContent = s.phase === "focus" ? "SKUPIENIE" : "PRZERWA";
      this.els.phase.className = "timer-phase" + (s.phase === "break" ? " break" : "");
      this.els.time.className = "timer-time";
      if (s.phase === "focus" && remaining <= this.WARN_MS) {
        this.els.time.classList.add("warn");
        this.els.phase.classList.add("warn");
      } else if (s.phase === "break") {
        this.els.time.classList.add("break");
      }
      this.els.startBtn.disabled = isRunning;
      this.els.pauseBtn.disabled = !isRunning;
      this.els.continueBtn.style.display = "none";
    }
  },

  playAlert() {
    try {
      if (!this._audioCtx) {
        this._audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      }
      const ctx = this._audioCtx;
      if (ctx.state === "suspended") {
        ctx.resume().catch(() => {});
      }
      const notes = [880, 880, 1175]; // A5, A5, D6 — sci-fi alert
      notes.forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.frequency.value = freq;
        osc.type = "sine";
        const start = ctx.currentTime + i * 0.22;
        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.exponentialRampToValueAtTime(0.28, start + 0.03);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.20);
        osc.start(start);
        osc.stop(start + 0.22);
      });
    } catch (_) {}
  },

  resetTitle() {
    document.title = "System — Asta Blokuje Shortsy";
  }
};

// =============================================================================
// PICKER PRZEDMIOTÓW (chipy multi-select)
// =============================================================================
const PICKER = {
  subjects: [],
  selected: new Set(),

  async init() {
    this.chipsEl = document.getElementById("picker-chips");
    this.form    = document.getElementById("picker-add-form");
    this.input   = document.getElementById("picker-add-input");

    this.form.addEventListener("submit", (e) => {
      e.preventDefault();
      this.addNew();
    });

    await this.load();
    this.render();
  },

  async load() {
    const [subjRes, pickRes] = await Promise.all([
      send("SUBJECTS_GET"),
      send("SESSION_PICK_GET")
    ]);
    this.subjects = (subjRes && subjRes.subjects) || [];
    this.selected = new Set((pickRes && pickRes.pick) || []);
  },

  render() {
    this.chipsEl.innerHTML = "";
    for (const name of this.subjects) {
      const chip = document.createElement("div");
      chip.className = "chip" + (this.selected.has(name) ? " on" : "");
      chip.textContent = name;

      const del = document.createElement("span");
      del.className = "chip-del";
      del.textContent = "✕";
      del.title = "Usuń przedmiot z listy";
      del.addEventListener("click", (e) => {
        e.stopPropagation();
        if (confirm(`Usunąć przedmiot "${name}" z listy?`)) this.remove(name);
      });
      chip.appendChild(del);

      chip.addEventListener("click", () => this.toggle(name));
      this.chipsEl.appendChild(chip);
    }
  },

  async toggle(name) {
    if (this.selected.has(name)) this.selected.delete(name);
    else this.selected.add(name);
    await send("SESSION_PICK_SET", { pick: [...this.selected] });
    this.render();
  },

  async addNew() {
    const name = this.input.value.trim();
    if (!name) return;
    if (this.subjects.some((s) => s.toLowerCase() === name.toLowerCase())) {
      this.input.value = "";
      return;
    }
    this.subjects.push(name);
    await send("SUBJECTS_SET", { subjects: this.subjects });
    this.selected.add(name);
    await send("SESSION_PICK_SET", { pick: [...this.selected] });
    this.input.value = "";
    this.render();
  },

  async remove(name) {
    this.subjects = this.subjects.filter((s) => s !== name);
    this.selected.delete(name);
    await send("SUBJECTS_SET", { subjects: this.subjects });
    await send("SESSION_PICK_SET", { pick: [...this.selected] });
    this.render();
  }
};

// =============================================================================
// RADAR (SVG, top 6 przedmiotów wg poziomu)
// =============================================================================
function renderRadar(subjects) {
  const wrap = document.getElementById("radar-wrap");
  const top6 = (subjects || []).filter((s) => s.lvl > 0).slice(0, 6);
  if (top6.length < 3) {
    wrap.innerHTML = `<div class="radar-empty">Radar potrzebuje co najmniej 3 przedmiotów z LVL > 0. Aktualnie: ${top6.length}.</div>`;
    return;
  }

  const size = 420;
  const cx = size / 2;
  const cy = size / 2 + 6;
  const R = size / 2 - 78;
  const n = top6.length;
  const maxLvl = Math.max(...top6.map((s) => s.lvl), 8);

  const angle = (i) => (-Math.PI / 2) + i * 2 * Math.PI / n;
  const pt = (i, r) => [cx + Math.cos(angle(i)) * R * r, cy + Math.sin(angle(i)) * R * r];

  const rings = [0.25, 0.5, 0.75, 1];
  const polyPoints = (r) => top6.map((_, i) => pt(i, r).join(",")).join(" ");
  const dataPoints = top6.map((s, i) => pt(i, Math.max(0.08, s.lvl / maxLvl)).join(",")).join(" ");

  let svg = `<svg viewBox="-118 -6 ${size + 236} ${size + 18}" preserveAspectRatio="xMidYMid meet">
    <defs>
      <radialGradient id="rfill" cx="50%" cy="50%" r="60%">
        <stop offset="0%" stop-color="var(--accent)" stop-opacity="0.42"/>
        <stop offset="100%" stop-color="var(--accent)" stop-opacity="0.10"/>
      </radialGradient>
    </defs>`;

  for (const r of rings) {
    svg += `<polygon points="${polyPoints(r)}" fill="none" stroke="var(--line)" stroke-width="1"/>`;
  }
  for (let i = 0; i < n; i++) {
    const [x, y] = pt(i, 1);
    svg += `<line x1="${cx}" y1="${cy}" x2="${x}" y2="${y}" stroke="var(--line)" stroke-width="1"/>`;
  }
  svg += `<polygon points="${dataPoints}" fill="url(#rfill)" stroke="var(--accent)" stroke-width="2.5" stroke-linejoin="round" style="filter: drop-shadow(0 0 8px var(--accent));"/>`;
  for (let i = 0; i < n; i++) {
    const s = top6[i];
    const [x, y] = pt(i, Math.max(0.08, s.lvl / maxLvl));
    svg += `<circle cx="${x}" cy="${y}" r="4" fill="var(--bg)" stroke="var(--accent)" stroke-width="2.5" style="filter: drop-shadow(0 0 5px var(--accent));"/>`;
  }
  for (let i = 0; i < n; i++) {
    const s = top6[i];
    const [x, y] = pt(i, 1.2);
    const anchor = Math.abs(x - cx) < 6 ? "middle" : (x > cx ? "start" : "end");
    svg += `<text x="${x}" y="${y}" text-anchor="${anchor}" dominant-baseline="middle">
      <tspan style="font-family:var(--font-head);font-weight:600;font-size:13px;fill:var(--ink);letter-spacing:0.5px;text-transform:uppercase;">${escapeHtml(s.name)}</tspan>
      <tspan dx="6" style="font-family:var(--font-display);font-weight:800;font-size:13px;fill:var(--accent);">${s.lvl}</tspan>
    </text>`;
  }
  svg += `</svg>`;
  wrap.innerHTML = svg;
}

// =============================================================================
// STATY (LVL gracza w hero)
// =============================================================================
function renderStats(progress) {
  document.getElementById("player-level").textContent = progress.playerLevel || 0;
  document.getElementById("player-rank").textContent = "RANGA · " + levelToRank(progress.playerLevel || 0);
}

// =============================================================================
// DZIENNY LICZNIK SESJI — tyka LIVE
// Wzor: (cycles_today × 55 min) + currentPhaseElapsedMs
// - cycles_today: ukonczone focusy w dzisiejszych sesjach (history + biezaca)
// - currentPhaseElapsedMs: ile czasu juz w biezacej fazie (focus lub break),
//   jesli Pomodoro lecial. Z snapshotu w background.js.
// Update co sek gdy Pomodoro lecial (interval lokalny).
// =============================================================================
const LIVE = {
  els: {},
  tickInterval: null,
  ctx: null, // cache kontekstu (cykle, snapshot) — tick czyta z tego

  init() {
    this.els.tile = document.getElementById("live-tile");
    this.els.time = document.getElementById("live-time");
    this.els.sub  = document.getElementById("live-sub");
  },

  async refresh(study) {
    if (!study) {
      const res = await chrome.storage.local.get(["astaStudy"]);
      study = res.astaStudy || {};
    }
    const stateRes = await chrome.storage.local.get([
      "astaPomoSnapshot", "astaSessionFocusMs", "astaFocusRunningSince", "astaSessionCycles"
    ]);
    const pomoSnap = stateRes.astaPomoSnapshot || null;
    const accumMs = Number(stateRes.astaSessionFocusMs) || 0;
    const since = stateRes.astaFocusRunningSince || null;
    const currentCycles = Number(stateRes.astaSessionCycles) || 0;

    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const ts = todayStart.getTime();

    // Dzisiejsze minuty nauki z historii — POMIJAMY otwarty wpis (active),
    // bo jego czas liczymy na zywo z AKUMULATORA (ponizej), zeby tykal plynnie.
    let committedTodayMin = 0;
    for (const sess of (study.history || [])) {
      if ((sess.start || 0) < ts) continue;
      if (sess.open) continue;  // aktywna sesja — liczona na zywo osobno
      if (typeof sess.focusMin === "number") committedTodayMin += sess.focusMin;
      else if ((sess.cycles || 0) > 0) committedTodayMin += sess.cycles * 45;
      else committedTodayMin += Math.max(0, (sess.end || 0) - (sess.start || 0)) / 60000;
    }

    this.ctx = {
      committedTodayMin,
      pomoSnap,
      accumMs,      // akumulator focusu sesji (ms)
      since,        // ts startu biezacego biegu focusu (lub null)
      currentCycles,
      studyActive: !!study.active,
      activeToday: !!(study.active && (study.sessionStart || 0) >= ts)
    };

    this.tick();
    this.scheduleTickIfNeeded();
  },

  scheduleTickIfNeeded() {
    // Tykamy gdy focus aktywnie biegnie (since ustawione)
    const running = !!(this.ctx && this.ctx.since);
    if (running && !this.tickInterval) {
      this.tickInterval = setInterval(() => this.tick(), 1000);
    } else if (!running && this.tickInterval) {
      clearInterval(this.tickInterval);
      this.tickInterval = null;
    }
  },

  // Zywy czas nauki aktywnej sesji = akumulator + biezacy bieg focusu.
  // PODLOGA: cykle × 45 (spojnie z getSessionFocusMin w background — migracja
  // i gwarancja ze ukonczony cykl nie ginie).
  liveActiveFocusMin() {
    const ctx = this.ctx;
    if (!ctx || !ctx.activeToday) return 0;
    let ms = ctx.accumMs;
    if (ctx.since) ms += Math.max(0, Date.now() - ctx.since);
    return Math.max(ms / 60000, (ctx.currentCycles || 0) * 45);
  },

  tick() {
    const ctx = this.ctx;
    if (!ctx) return;

    // Dzisiejszy CZAS NAUKI = zapisane (z historii) + zywy focus aktywnej sesji
    const totalMin = ctx.committedTodayMin + this.liveActiveFocusMin();
    const totalSec = Math.floor(totalMin * 60);
    const h = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    this.els.time.textContent =
      `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;

    const snap = ctx.pomoSnap;
    const focusRunning = !!ctx.since;  // akumulator aktywnie liczy = focus biegnie
    if (focusRunning) {
      this.els.tile.classList.add("active");
      this.els.sub.textContent = "Nauka leci · zapis na żywo co minutę";
    } else if (snap && snap.phase === "break" && snap.startedAt !== null) {
      this.els.tile.classList.remove("active");
      this.els.sub.textContent = "Przerwa · czas nauki wstrzymany";
    } else if (ctx.studyActive) {
      this.els.tile.classList.remove("active");
      this.els.sub.textContent = "Sesja aktywna · Pomodoro stoi";
    } else if (totalMin > 0) {
      this.els.tile.classList.remove("active");
      this.els.sub.textContent = "Dzisiejszy czas nauki (zapisany)";
    } else {
      this.els.tile.classList.remove("active");
      this.els.sub.textContent = "Brak nauki dzisiaj";
    }
  }
};

// =============================================================================
// DZIENNY CEL (X / 2h + emoji status)
// =============================================================================
const DAILY_GOAL_MIN = 120;

function renderDailyGoal(progress) {
  const today = new Date().getDate();
  const entry = (progress.calendar || []).find((c) => c.day === today);
  const todayMin = entry ? Math.round(entry.minutes) : 0;
  const pct = Math.min(100, Math.round(todayMin / DAILY_GOAL_MIN * 100));

  // Aktualna godzina dnia → ile MIN powinno się znaleźć w tym momencie żeby
  // wyrobić cel 120 min do 22:00 (zakladamy "pracowity dzien" 8:00–22:00)
  const now = new Date();
  const hour = now.getHours() + now.getMinutes() / 60;
  const dayStart = 8;  // godzina od ktorej "ide na cel"
  const dayEnd = 22;
  const elapsedDay = Math.max(0, Math.min(1, (hour - dayStart) / (dayEnd - dayStart)));
  const expectedMin = elapsedDay * DAILY_GOAL_MIN;

  // Status emoji wzgledem oczekiwanego tempa
  let emoji = "📍", goalCls = "";
  if (todayMin >= DAILY_GOAL_MIN) { emoji = "✅"; goalCls = "goal-done"; }
  else if (todayMin >= expectedMin * 1.2) { emoji = "🚀"; }   // wyprzedzasz tempo o 20%+
  else if (todayMin < expectedMin * 0.6 && elapsedDay > 0.3) { emoji = "🐢"; goalCls = "goal-behind"; }

  document.getElementById("goal-emoji").textContent = emoji;
  document.getElementById("goal-current").textContent = fmtMin(todayMin);
  document.getElementById("goal-bar-fill").style.width = pct + "%";

  const goalTile = document.getElementById("goal-bar-fill").closest(".stat");
  goalTile.classList.remove("goal-done", "goal-behind");
  if (goalCls) goalTile.classList.add(goalCls);

  const remaining = Math.max(0, DAILY_GOAL_MIN - todayMin);
  document.getElementById("goal-sub").textContent =
    remaining === 0 ? "Cel osiągnięty! Każda kolejna minuta to bonus 🎯"
                    : `Pozostało ${remaining} min do celu`;
}

// =============================================================================
// AGREGACJA DANYCH — minuty per dzień z history
// =============================================================================
// Minuty NAUKI per dzien — liczone TAK SAMO jak progress.js:
//   sesja z cyklami → cycles × 45 (czysty focus, bez przerw i bezczynnosci)
//   legacy bez cykli → (end - start) wall-clock
// Aktywna sesja jest juz w historii jako OTWARTY wpis (zapis na zywo przez
// background), wiec liczymy WSZYSTKO z historii — bez osobnego doliczania.
function aggregateDailyMinutes(study, currentCycles, fromTs, toTs) {
  const result = {};
  const history = (study && study.history) || [];

  const addToDay = (startTs, minutes) => {
    if (minutes <= 0) return;
    if (startTs < fromTs || startTs > toTs) return;
    const dk = dayKeyOf(new Date(startTs));
    result[dk] = (result[dk] || 0) + minutes;
  };

  for (const sess of history) {
    const cycles = sess.cycles || 0;
    let min;
    if (typeof sess.focusMin === "number") {
      min = sess.focusMin;                            // faktyczne minuty nauki
    } else if (cycles > 0) {
      min = cycles * 45;                              // czysty focus
    } else {
      min = Math.max(0, (sess.end || 0) - (sess.start || 0)) / 60000; // legacy
    }
    addToDay(sess.start || 0, min);
  }

  return result;
}

function dayKeyOf(date) {
  return date.getFullYear() + "-" +
         String(date.getMonth() + 1).padStart(2, "0") + "-" +
         String(date.getDate()).padStart(2, "0");
}

// Czas w formacie czytelnym ("5h 55min" / "1 h" / "45 min")
function fmtMin(min) {
  min = Math.round(Number(min) || 0);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (m === 0) return `${h} h`;
  return `${h}h ${m}min`;
}

// Wersja kompaktowa dla napisów nad słupkami ("5h55" / "5h" / "45m")
function fmtMinShort(min) {
  min = Math.round(Number(min) || 0);
  if (min < 60) return `${min}m`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (m === 0) return `${h}h`;
  return `${h}h${m}`;
}

// =============================================================================
// WYKRES 30 DNI: slupki + 7-day moving average
// =============================================================================
function renderChart30Days(study, currentCycles) {
  const wrap = document.getElementById("chart-30days");
  const foot = document.getElementById("chart-30days-foot");

  // Generuj 30 dni wstecz od dziś (today-29 .. today)
  const now = new Date();
  now.setHours(23, 59, 59, 999);
  const cutoff = now.getTime() - 29 * 86400000;
  const startBound = new Date(cutoff);
  startBound.setHours(0, 0, 0, 0);

  const dailyMap = aggregateDailyMinutes(study, currentCycles, startBound.getTime(), now.getTime());

  const days = [];
  for (let i = 29; i >= 0; i--) {
    const d = new Date(now);
    d.setDate(d.getDate() - i);
    const dk = dayKeyOf(d);
    days.push({ date: d, dk, minutes: Math.round(dailyMap[dk] || 0) });
  }

  const hasAnyData = days.some(d => d.minutes > 0);
  if (!hasAnyData) {
    wrap.innerHTML = '<div class="chart-empty">Brak danych — pierwsze sesje zaczną budować wykres.</div>';
    foot.innerHTML = "";
    return;
  }

  // 7-day moving average
  const movAvg = days.map((_, i) => {
    let sum = 0, n = 0;
    for (let j = Math.max(0, i - 6); j <= i; j++) { sum += days[j].minutes; n++; }
    return n > 0 ? sum / n : 0;
  });

  // SVG
  const W = 480, H = 140;
  const padL = 6, padR = 6, padT = 8, padB = 18;
  const innerW = W - padL - padR;
  const innerH = H - padT - padB;
  const maxMin = Math.max(120, ...days.map(d => d.minutes), ...movAvg);
  const barW = innerW / 30 - 1;

  let svg = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
    <defs>
      <linearGradient id="barGrad30" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="var(--accent)" stop-opacity="0.95"/>
        <stop offset="100%" stop-color="var(--accent)" stop-opacity="0.35"/>
      </linearGradient>
    </defs>`;

  // Linia pozioma na poziomie 120 min (cel dzienny) — DASHED
  const goalY = padT + innerH * (1 - 120 / maxMin);
  if (goalY > padT && goalY < padT + innerH) {
    svg += `<line x1="${padL}" y1="${goalY}" x2="${W - padR}" y2="${goalY}"
      stroke="var(--good)" stroke-width="0.8" stroke-dasharray="3 3" opacity="0.5"/>`;
    svg += `<text x="${W - padR - 2}" y="${goalY - 3}" text-anchor="end"
      fill="var(--good)" opacity="0.7"
      style="font-family:var(--font-head);font-size:8px;letter-spacing:0.5px;">CEL 2H</text>`;
  }

  // Slupki
  days.forEach((d, i) => {
    const x = padL + i * (innerW / 30) + 0.5;
    const barH = d.minutes > 0 ? Math.max(2, innerH * d.minutes / maxMin) : 0;
    const y = padT + innerH - barH;
    if (barH > 0) {
      svg += `<rect x="${x}" y="${y}" width="${barW}" height="${barH}"
        fill="url(#barGrad30)" rx="1"/>`;
    }
  });

  // Moving average line
  const points = movAvg.map((v, i) => {
    const x = padL + i * (innerW / 30) + barW / 2;
    const y = padT + innerH * (1 - v / maxMin);
    return `${x},${y}`;
  }).join(" ");
  svg += `<polyline points="${points}" fill="none" stroke="var(--gold)"
    stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
    style="filter: drop-shadow(0 0 4px var(--gold));"/>`;

  // X-axis labels — co 5 dni
  for (let i = 0; i < 30; i += 5) {
    const x = padL + i * (innerW / 30) + barW / 2;
    const label = String(days[i].date.getDate());
    svg += `<text x="${x}" y="${H - 4}" text-anchor="middle"
      fill="var(--ink-2)" opacity="0.6"
      style="font-family:var(--font-head);font-size:9px;letter-spacing:0.3px;">${label}</text>`;
  }

  svg += `</svg>`;
  wrap.innerHTML = svg;

  // Footer stats
  const totalMin = days.reduce((s, d) => s + d.minutes, 0);
  const activeDays = days.filter(d => d.minutes > 0).length;
  const best = days.reduce((b, d) => d.minutes > b.minutes ? d : b, days[0]);
  const avg7Today = movAvg[movAvg.length - 1];
  foot.innerHTML = `
    <span>Razem 30d: <strong>${(totalMin / 60).toFixed(1)} h</strong></span>
    <span>Aktywne dni: <strong>${activeDays}/30</strong></span>
    <span class="best">Najlepszy dzień: <strong>${fmtMin(best.minutes)}</strong></span>
    <span>Średnia 7d: <strong>${fmtMin(avg7Today)}/dzień</strong></span>
  `;
}

// =============================================================================
// WYKRES TYGODNIA: pon–ndz, 7 slupkow
// =============================================================================
const WEEKDAY_NAMES = ["Pon", "Wto", "Śro", "Czw", "Pią", "Sob", "Ndz"];

function renderChartWeek(study, currentCycles) {
  const wrap = document.getElementById("chart-week");
  const foot = document.getElementById("chart-week-foot");
  const totalEl = document.getElementById("week-total");

  // Bieżący tydzień pon–ndz (poniedzialek to dzien 1, w JS niedziela = 0)
  const now = new Date();
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const dow = today.getDay() === 0 ? 7 : today.getDay(); // pon=1 ... ndz=7
  const monday = new Date(today);
  monday.setDate(today.getDate() - (dow - 1));
  const sunday = new Date(monday);
  sunday.setDate(monday.getDate() + 6);
  sunday.setHours(23, 59, 59, 999);

  const dailyMap = aggregateDailyMinutes(study, currentCycles, monday.getTime(), sunday.getTime());

  const days = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(monday);
    d.setDate(monday.getDate() + i);
    const dk = dayKeyOf(d);
    days.push({
      label: WEEKDAY_NAMES[i],
      minutes: Math.round(dailyMap[dk] || 0),
      isToday: d.getTime() === today.getTime()
    });
  }

  const hasAnyData = days.some(d => d.minutes > 0);
  if (!hasAnyData) {
    wrap.innerHTML = '<div class="chart-empty">Brak danych — wykres rośnie wraz z tygodniem.</div>';
    foot.innerHTML = "";
    totalEl.textContent = "";
    return;
  }

  const maxMin = Math.max(120, ...days.map(d => d.minutes));
  const bestIdx = days.reduce((bi, d, i) => d.minutes > days[bi].minutes ? i : bi, 0);

  const W = 280, H = 140;
  const padL = 8, padR = 8, padT = 10, padB = 22;
  const innerW = W - padL - padR;
  const innerH = H - padT - padB;
  const slot = innerW / 7;
  const barW = slot - 6;

  let svg = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
    <defs>
      <linearGradient id="barGradWeek" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="var(--accent)" stop-opacity="0.95"/>
        <stop offset="100%" stop-color="var(--accent)" stop-opacity="0.35"/>
      </linearGradient>
      <linearGradient id="barGradBest" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="var(--gold)" stop-opacity="1"/>
        <stop offset="100%" stop-color="var(--gold)" stop-opacity="0.4"/>
      </linearGradient>
    </defs>`;

  // Linia celu 120 min
  const goalY = padT + innerH * (1 - 120 / maxMin);
  if (goalY > padT && goalY < padT + innerH) {
    svg += `<line x1="${padL}" y1="${goalY}" x2="${W - padR}" y2="${goalY}"
      stroke="var(--good)" stroke-width="0.8" stroke-dasharray="3 3" opacity="0.5"/>`;
  }

  days.forEach((d, i) => {
    const x = padL + i * slot + (slot - barW) / 2;
    const barH = d.minutes > 0 ? Math.max(3, innerH * d.minutes / maxMin) : 3;
    const y = padT + innerH - barH;
    const isBest = i === bestIdx && d.minutes > 0;
    const fill = isBest ? "url(#barGradBest)" : "url(#barGradWeek)";
    svg += `<rect x="${x}" y="${y}" width="${barW}" height="${barH}"
      fill="${fill}" rx="2" ${d.isToday ? `stroke="var(--accent-2)" stroke-width="1.5"` : ""}/>`;
    // Czas nad slupkiem (kompaktowy format: "5h55" / "5h" / "45m")
    if (d.minutes > 0) {
      svg += `<text x="${x + barW / 2}" y="${y - 3}" text-anchor="middle"
        fill="${isBest ? "var(--gold)" : "var(--accent-2)"}"
        style="font-family:var(--font-display);font-weight:700;font-size:9px;">${fmtMinShort(d.minutes)}</text>`;
    }
    // Label dnia
    svg += `<text x="${x + barW / 2}" y="${H - 6}" text-anchor="middle"
      fill="${d.isToday ? "var(--ink)" : "var(--ink-2)"}" opacity="${d.isToday ? "1" : "0.7"}"
      style="font-family:var(--font-head);font-size:10px;font-weight:${d.isToday ? "700" : "500"};letter-spacing:0.5px;text-transform:uppercase;">${d.label}</text>`;
  });

  svg += `</svg>`;
  wrap.innerHTML = svg;

  const totalMin = days.reduce((s, d) => s + d.minutes, 0);
  totalEl.textContent = `Razem: ${(totalMin / 60).toFixed(1)} h`;
  foot.innerHTML = `
    <span class="best">Najlepszy: <strong>${days[bestIdx].label} (${fmtMin(days[bestIdx].minutes)})</strong></span>
    <span>Średnio dziennie: <strong>${fmtMin(totalMin / 7)}</strong></span>
  `;
}

// =============================================================================
// LISTA PRZEDMIOTÓW (karty z rangą E-S + sort)
// =============================================================================
const LIST = {
  subjects: [],
  sort: "lvl",

  init() {
    this.grid  = document.getElementById("subjects-grid");
    this.count = document.getElementById("subjects-count");
    document.querySelectorAll(".seg [data-sort]").forEach((b) => {
      b.addEventListener("click", () => {
        document.querySelectorAll(".seg [data-sort]").forEach((x) => x.classList.remove("on"));
        b.classList.add("on");
        this.sort = b.dataset.sort;
        this.render();
      });
    });
  },

  setSubjects(subjects) {
    this.subjects = subjects || [];
    this.count.textContent = this.subjects.length;
    this.render();
  },

  render() {
    if (this.subjects.length === 0) {
      this.grid.innerHTML = '<div class="empty-state">Brak danych. Po pierwszej sesji z wybranym przedmiotem pojawi się tu karta.</div>';
      return;
    }
    const sorted = [...this.subjects];
    if (this.sort === "lvl")   sorted.sort((a, b) => b.lvl - a.lvl || b.pct - a.pct);
    if (this.sort === "hours") sorted.sort((a, b) => b.hours - a.hours);
    if (this.sort === "rust")  sorted.sort((a, b) => (b.rust ? 1 : 0) - (a.rust ? 1 : 0) || b.idleDays - a.idleDays);
    this.grid.innerHTML = sorted.map((s) => this.cardHtml(s)).join("");
  },

  cardHtml(s) {
    // "(bez przedmiotu)" = czas nauki bez wybranego przedmiotu w pickerze.
    // Swieci na czerwono jako przypomnienie: wybieraj przedmiot przed sesja!
    const isNoSubject = s.name === "(bez przedmiotu)";

    const rank = levelToRank(s.lvl);
    const status = isNoSubject ? "WYBIERZ PRZEDMIOT" : (s.rust ? "ZANIEDBANY" : "AKTYWNY");

    // Trend PRAWDZIWY: ▲ ROŚNIE tylko gdy faktycznie dorzucony czas DZIŚ.
    //   gainedToday  → ▲ ROŚNIE (zielony)
    //   rust         → ▼ SPADA (idle > 5 dni, decay)
    //   reszta       → — STABILNIE (bez ruchu dzis, ale nie rdzewieje)
    let trendIcon, trendCls, trendText;
    if (s.gainedToday) {
      trendIcon = "▲"; trendCls = "trend-up";
      trendText = `ROŚNIE · +${s.todayMin} min dziś`;
    } else if (s.rust) {
      trendIcon = "▼"; trendCls = "trend-down";
      trendText = `SPADA · ${s.idleDays} dni przerwy`;
    } else {
      trendIcon = "—"; trendCls = "trend-flat";
      trendText = s.idleDays >= 1 ? `STABILNIE · ${s.idleDays} dni temu` : "STABILNIE";
    }
    const nextText = s.rust ? "ODŚWIEŻ →" : `DO LVL ${s.lvl + 1}: ${s.minToNext} MIN`;

    if (isNoSubject) {
      return `
        <div class="card panel lit clip no-subject">
          <i class="bracket tl"></i><i class="bracket tr"></i><i class="bracket bl"></i><i class="bracket br"></i>
          <div class="top">
            <span>◤ NIEPRZYPISANE</span>
            <span class="st">⚠ WYBIERZ PRZEDMIOT</span>
          </div>
          <div class="body">
            <div class="rankbadge" style="--rc: var(--bad)">
              <span class="rk">?</span>
              <span class="rl">RANK</span>
            </div>
            <div class="meta">
              <div class="nm">Bez przedmiotu</div>
              <div class="lv">LVL ${s.lvl} · ${s.hours} H</div>
              <div class="xp"><i style="width: ${s.pct}%"></i></div>
              <div class="foot">
                <span class="trend-down">⚠ Nauka bez tematu</span>
                <span class="next">Wybieraj w Pomodoro →</span>
              </div>
            </div>
          </div>
        </div>
      `;
    }

    return `
      <div class="card panel lit clip ${s.rust ? "rust" : ""}">
        <i class="bracket tl"></i><i class="bracket tr"></i><i class="bracket bl"></i><i class="bracket br"></i>
        <div class="top">
          <span>◤ ${rank}-RANK</span>
          <span class="st">${status}</span>
        </div>
        <div class="body">
          <div class="rankbadge" style="--rc: var(--rank-${rank})">
            <span class="rk">${rank}</span>
            <span class="rl">RANK</span>
          </div>
          <div class="meta">
            <div class="nm">${escapeHtml(s.name)}</div>
            <div class="lv">LVL ${s.lvl} · ${s.hours} H</div>
            <div class="xp"><i style="width: ${s.pct}%"></i></div>
            <div class="foot">
              <span class="${trendCls}">${trendIcon} ${trendText}</span>
              <span class="next">${nextText}</span>
            </div>
          </div>
        </div>
      </div>
    `;
  }
};

// =============================================================================
// QUEST BOARD (dzienne zadania w astaQuests)
// =============================================================================
const QUESTS = {
  list: [],

  init() {
    this.listEl     = document.getElementById("quest-list");
    this.activeEl   = document.getElementById("quest-active");
    this.pcountEl   = document.getElementById("quest-pcount");
    this.pbarFill   = document.getElementById("quest-pbar-fill");
    this.pcashEl    = document.getElementById("quest-pcash");
    this.doneEl     = document.getElementById("quests-done");
    this.totalEl    = document.getElementById("quests-total");
    this.form       = document.getElementById("quest-add-form");
    this.input      = document.getElementById("quest-input");
    this.rewardInp  = document.getElementById("quest-reward");

    this.form.addEventListener("submit", (e) => {
      e.preventDefault();
      this.add();
    });
  },

  async load() {
    const res = await send("QUESTS_GET");
    this.list = (res && res.quests) || [];
    this.render();
  },

  async save() {
    await send("QUESTS_SET", { quests: this.list });
  },

  render() {
    const total = this.list.length;
    const doneList = this.list.filter((q) => q.done);
    const doneCount = doneList.length;
    const cash = doneList.reduce((sum, q) => sum + (Number(q.reward) || 0), 0);
    const pct = total ? Math.round(doneCount / total * 100) : 0;
    const active = this.list.find((q) => !q.done) || null;

    this.totalEl.textContent = total;
    this.doneEl.textContent = doneCount;
    this.pcountEl.textContent = `${doneCount}/${total}`;
    this.pbarFill.style.width = pct + "%";
    this.pcashEl.textContent = `${cash.toLocaleString("pl-PL")} zł`;

    if (active) {
      this.activeEl.classList.remove("empty");
      this.activeEl.innerHTML = `
        <span class="ab-k">TERAZ</span>
        <span class="ab-name">${escapeHtml(active.text)}</span>
        <span class="ab-rw">+${(Number(active.reward) || 0).toLocaleString("pl-PL")} zł</span>
      `;
    } else {
      this.activeEl.classList.add("empty");
      this.activeEl.innerHTML = `
        <span class="ab-k">—</span>
        <span class="ab-name">${total ? "Wszystkie zadania ukończone" : "Brak zadań na dziś"}</span>
      `;
    }

    if (total === 0) {
      this.listEl.innerHTML = '<div class="empty-state" style="padding:14px;">Dodaj pierwsze zadanie na dziś ↓</div>';
    } else {
      this.listEl.innerHTML = this.list.map((q) => `
        <div class="quest-item ${q.done ? "done" : ""}" data-id="${q.id}">
          <div class="qbox">${q.done ? "✓" : ""}</div>
          <div class="qtext">
            <div class="qname">${escapeHtml(q.text)}</div>
            ${q.subject ? `<div class="qsub">${escapeHtml(q.subject)}</div>` : ""}
          </div>
          <div class="qrw">+${(Number(q.reward) || 0).toLocaleString("pl-PL")} zł</div>
          <div class="qdel" title="Usuń">✕</div>
        </div>
      `).join("");
      this.listEl.querySelectorAll(".quest-item").forEach((el) => {
        const id = el.dataset.id;
        el.addEventListener("click", (e) => {
          if (e.target.classList.contains("qdel")) return;
          this.toggle(id);
        });
        el.querySelector(".qdel").addEventListener("click", (e) => {
          e.stopPropagation();
          this.del(id);
        });
      });
    }
  },

  async toggle(id) {
    this.list = this.list.map((q) => String(q.id) === String(id) ? { ...q, done: !q.done } : q);
    await this.save();
    this.render();
  },

  async del(id) {
    this.list = this.list.filter((q) => String(q.id) !== String(id));
    await this.save();
    this.render();
  },

  async add() {
    const text = this.input.value.trim();
    if (!text) return;
    const reward = Math.max(0, parseInt(this.rewardInp.value, 10) || 0);
    this.list.push({
      id: Date.now(),
      text,
      subject: "",
      reward,
      done: false,
      createdAt: Date.now()
    });
    await this.save();
    this.input.value = "";
    this.rewardInp.value = "1";
    this.input.focus();
    this.render();
  }
};

// =============================================================================
// MAIN INIT — odswiezanie progressu z background, listenery na storage
// =============================================================================
async function refreshProgress() {
  // Jednym strzalem: progress (policzony przez progress.js) + raw study + cykle
  // biezacej sesji (do wykresow i live timera, spojnie z progress.js)
  const [progressRes, storageRes] = await Promise.all([
    send("PROGRESS_GET"),
    chrome.storage.local.get(["astaStudy", "astaSessionCycles"])
  ]);
  if (!progressRes || !progressRes.ok) return;
  const p = progressRes.progress;
  const study = storageRes.astaStudy || { history: [] };
  const currentCycles = Number(storageRes.astaSessionCycles) || 0;

  renderStats(p);
  renderRadar(p.subjects);
  LIST.setSubjects(p.subjects);
  renderChart30Days(study, currentCycles);
  renderChartWeek(study, currentCycles);
  LIVE.refresh(study);
}

async function init() {
  POMO.init();
  LIVE.init();
  await PICKER.init();
  QUESTS.init();
  LIST.init();
  await QUESTS.load();
  await refreshProgress();

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes.astaStudy || changes.astaSubjects) {
      refreshProgress();
    }
    if (changes.astaSessionCycles || changes.astaPomoSnapshot ||
        changes.astaSessionFocusMs || changes.astaFocusRunningSince) {
      // Zmiana stanu nauki/timera/akumulatora → odśwież "Dzisiejsza sesja"
      LIVE.refresh();
    }
    if (changes.astaSessionPick && PICKER.selected) {
      // Inny tab zmienil wybor — przeladuj picker
      PICKER.selected = new Set(changes.astaSessionPick.newValue || []);
      PICKER.render();
    }
    if (changes.astaQuests) {
      QUESTS.load();
    }
  });

}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", init);
} else {
  init();
}
