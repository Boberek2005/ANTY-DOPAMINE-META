/* =============================================================================
   progress.js  —  "MÓZG" systemu rozwoju (Solo Leveling)
   -----------------------------------------------------------------------------
   Czyste funkcje, bez DOM i bez chrome.* — liczą poziomy, kasę, streak,
   kalendarz i bonusy z Twojego ISTNIEJĄCEGO modelu danych `astaStudy`.

   Użycie (zarówno w background.js, popup.js jak i system.js):
     importScripts('progress.js')            // w service workerze (MV3)
     <script src="progress.js"></script>     // w popup.html / system.html
     const prog = Progress.compute(astaStudy);

   Wszystkie reguły siedzą w CONFIG — zmieniasz w jednym miejscu.
   ============================================================================= */
(function (root) {
  "use strict";

  const CONFIG = {
    ZL_PER_HOUR: 28,            // stawka bazowa: 28 zł / godzinę nauki
    MIN_PER_LEVEL_1: 75,        // 75 min = LVL 1
    LEVEL_GROWTH: 0.5,          // każdy kolejny poziom dłuższy o +50% bazy (krzywa rosnąca)
    MAX_LEVEL: 99,

    DAY_GOAL_MIN: 120,          // dzień "zaliczony" do streaka/kalendarza = ≥ 120 min (2h)

    DECAY_AFTER_DAYS: 5,        // po tylu dniach bez nauki przedmiot zaczyna rdzewieć
    DECAY_PCT_PER_DAY: 0.04,    // tempo cofania paska (4% paska/dzień). Poziom = PODŁOGA (nie spada poniżej pełnego LVL)

    // Bonus za rytm 45/10 (premiuje przerwy). Liczone z session.cycles (patrz README).
    // Wartosci zredukowane o 60% wzgledem README (0.20 → 0.08, 0.30 → 0.12).
    BONUS_CYCLE_1: 0.08,        // 1. cykl +8%
    BONUS_CYCLE_N: 0.12,        // 2. i każdy kolejny +12% (maks)
    SPLIT_EQUAL: true,          // kilka przedmiotów w sesji → czas dzielony PO RÓWNO
  };

  // ---- pomocnicze: poziomy ----------------------------------------------------
  // Minuty potrzebne, by zdobyć KONKRETNY poziom (n-ty), krzywa rosnąca.
  function minutesForLevel(n) {
    return CONFIG.MIN_PER_LEVEL_1 * (1 + (n - 1) * CONFIG.LEVEL_GROWTH);
  }
  // Skumulowane minuty, by OSIĄGNĄĆ poziom L (czyli mieć go ukończony).
  function cumulativeMinutes(L) {
    let sum = 0;
    for (let i = 1; i <= L; i++) sum += minutesForLevel(i);
    return sum;
  }
  // Z całkowitych minut → { lvl, pct (0-100 do następnego), minToNext, floorMin }
  function levelFromMinutes(totalMin) {
    let lvl = 0;
    while (lvl < CONFIG.MAX_LEVEL && totalMin >= cumulativeMinutes(lvl + 1)) lvl++;
    const base = cumulativeMinutes(lvl);            // start bieżącego poziomu (PODŁOGA)
    const need = minutesForLevel(lvl + 1);          // ile trzeba na następny
    const into = totalMin - base;
    const pct = need > 0 ? Math.min(100, Math.round((into / need) * 100)) : 0;
    return { lvl, pct, minToNext: Math.max(0, Math.round(need - into)), floorMin: base };
  }

  // ---- daty -------------------------------------------------------------------
  function dayKey(ts) {
    const d = new Date(ts);
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }
  function daysBetween(a, b) {
    return Math.floor((b - a) / 86400000);
  }

  // ---- bonus za rytm ----------------------------------------------------------
  // cycles = liczba ukończonych cykli 45/10 w sesji (zapisuje Pomodoro, patrz README).
  // Zwraca mnożnik dodatkowy do nagrody za CZAS tej sesji.
  function rhythmBonusFactor(cycles) {
    if (!cycles || cycles < 1) return 0;     // 3h ciągiem bez przerw = 0 cykli = bez bonusu
    let f = CONFIG.BONUS_CYCLE_1;
    if (cycles >= 2) f += (cycles - 1) * CONFIG.BONUS_CYCLE_N;
    // uśredniamy do mnożnika na całą sesję (bonus liczony od części "w rytmie")
    return f / cycles; // średni bonus na cykl → stosowany do godzin w rytmie
  }

  // =============================================================================
  // GŁÓWNA FUNKCJA: compute(astaStudy)
  //   astaStudy = { history:[{ start, end, log, subjects?:[..], cycles?:N }], ... }
  // =============================================================================
  function compute(astaStudy, now) {
    now = now || Date.now();
    const history = (astaStudy && astaStudy.history) || [];

    const subjects = {};   // name -> { minutes, lastAt, rhythmMin }
    const dayMinutes = {}; // dayKey -> minuty łącznie (do streaka/kalendarza)
    let bonusZl = 0;

    const todayK = dayKey(now);  // klucz dzisiejszego dnia — do wykrycia realnego wzrostu

    function ensure(name) {
      if (!subjects[name]) subjects[name] = { name, minutes: 0, lastAt: 0, rhythmMin: 0, todayMin: 0 };
      return subjects[name];
    }

    for (const sess of history) {
      const cycles = sess.cycles || 0;
      let min;
      if (typeof sess.focusMin === "number") {
        // Nowy model: faktyczne minuty nauki (ukonczone cykle × 45 + niedokonczony
        // focus). Zakonczenie sesji w trakcie cyklu NIE kasuje progresu.
        min = sess.focusMin;
      } else if (cycles > 0) {
        // Starsze sesje z cyklami ale bez focusMin → cykle × 45
        min = cycles * 45;
      } else {
        // Legacy sesja bez cycles — fallback do (end - start) jak wcześniej.
        const dur = Math.max(0, (sess.end || 0) - (sess.start || 0));
        min = dur / 60000;
      }
      if (min <= 0) continue;

      // dzień (do streaka / kalendarza)
      const dk = dayKey(sess.start);
      dayMinutes[dk] = (dayMinutes[dk] || 0) + min;

      // przedmioty (split po równo, jeśli kilka)
      const subs = (sess.subjects && sess.subjects.length) ? sess.subjects : ["(bez przedmiotu)"];
      const per = CONFIG.SPLIT_EQUAL ? min / subs.length : min;
      const rhythmMinTotal = cycles * 45;                 // ile minut sesji było "w rytmie"
      const bonusFactor = rhythmBonusFactor(cycles);

      const sessIsToday = dayKey(sess.start) === todayK;
      for (const name of subs) {
        const s = ensure(name);
        s.minutes += per;
        s.lastAt = Math.max(s.lastAt, sess.start || 0);
        s.rhythmMin += (CONFIG.SPLIT_EQUAL ? rhythmMinTotal / subs.length : rhythmMinTotal);
        if (sessIsToday) s.todayMin += per;   // minuty dorzucone DZIS → realny wzrost
      }
      // kasa bonusowa za rytm tej sesji
      bonusZl += (rhythmMinTotal / 60) * CONFIG.ZL_PER_HOUR * bonusFactor;
    }

    // złóż listę przedmiotów z poziomami + decay
    const subjectList = Object.values(subjects).map((s) => {
      const lf = levelFromMinutes(s.minutes);
      const idleDays = s.lastAt ? daysBetween(s.lastAt, now) : 999;
      let pct = lf.pct, rust = false;
      if (idleDays > CONFIG.DECAY_AFTER_DAYS) {
        rust = true;
        const lost = (idleDays - CONFIG.DECAY_AFTER_DAYS) * CONFIG.DECAY_PCT_PER_DAY * 100;
        pct = Math.max(0, lf.pct - lost);   // pasek cofa się, ale LVL (podłoga) zostaje
      }
      return {
        name: s.name,
        lvl: lf.lvl,
        pct: Math.round(pct),
        hours: Math.round(s.minutes / 60 * 10) / 10,
        minToNext: lf.minToNext,
        idleDays,
        rust,
        todayMin: Math.round(s.todayMin),     // minuty dorzucone dzisiaj
        gainedToday: s.todayMin > 0,           // czy przedmiot REALNIE rosl dzisiaj
      };
    }).sort((a, b) => b.lvl - a.lvl || b.hours - a.hours);

    // kasa bazowa (28 zł/h z całego czasu)
    const totalMin = Object.values(dayMinutes).reduce((a, b) => a + b, 0);
    const baseZl = (totalMin / 60) * CONFIG.ZL_PER_HOUR;

    // streak: ile dni z rzędu (licząc wstecz od dziś/wczoraj) z ≥ DAY_GOAL_MIN
    let streak = 0;
    for (let i = 0; i < 400; i++) {
      const dk = dayKey(now - i * 86400000);
      const ok = (dayMinutes[dk] || 0) >= CONFIG.DAY_GOAL_MIN;
      if (ok) streak++;
      else if (i === 0) continue;   // dziś jeszcze może się nie wyrobić — nie zrywaj
      else break;
    }

    // kalendarz bieżącego miesiąca: które dni "zaliczone"
    const d = new Date(now);
    const y = d.getFullYear(), mo = d.getMonth();
    const daysInMonth = new Date(y, mo + 1, 0).getDate();
    const calendar = [];
    for (let day = 1; day <= daysInMonth; day++) {
      const dk = y + "-" + String(mo + 1).padStart(2, "0") + "-" + String(day).padStart(2, "0");
      calendar.push({ day, minutes: Math.round(dayMinutes[dk] || 0), done: (dayMinutes[dk] || 0) >= CONFIG.DAY_GOAL_MIN });
    }

    const best = subjectList[0] || null;
    return {
      subjects: subjectList,
      totalHours: Math.round(totalMin / 60 * 10) / 10,
      playerLevel: Math.round(subjectList.reduce((s, x) => s + x.lvl, 0) / 2) || 0,
      cash: { base: Math.round(baseZl), bonus: Math.round(bonusZl), total: Math.round(baseZl + bonusZl) },
      streak,
      calendar,
      best: best ? { name: best.name, lvl: best.lvl, hours: best.hours } : null,
    };
  }

  root.Progress = { compute, levelFromMinutes, CONFIG };
})(typeof self !== "undefined" ? self : this);
