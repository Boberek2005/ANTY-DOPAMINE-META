/*
  fb-content.js — wersja "instant redirect".

  Co robi:
   1. Na facebook.com/ (homepage) — od razu przekierowuje na Messenger.
   2. Po przekierowaniu, w prawym dolnym rogu Messengera pojawia sie maly
      przycisk "Wejdz na Facebook" z 10-sekundowym countdownem.
      Po klikniecu wpuszcza na FB bez kolejnego redirectu (sessionStorage flag).
      Po 10 sekundach przycisk znika.
   3. Bazowe ukrywanie sugerowanych postow, Rolek, Stories w feedzie zostaje
      (gdyby user wszedl recznie na FB przez przycisk).
   4. Messenger, konkretne posty, grupy, profile — nietkniete.
*/

(() => {
  "use strict";

  const STORAGE_KEY = "astaState";
  const STUDY_KEY = "astaStudy";
  const STUDY_FB_URL_KEY = "astaStudyMessengerUrl";
  const FEED_BLOCK_KEY = "astaFeedBlockManual";
  const POMO_KEY = "astaPomoSnapshot";
  const DEFAULT_MESSENGER_URL = "https://www.facebook.com/messages/t/";

  // SessionStorage flagi (zniknie po zamknieciu karty / przegladarki):
  //  asta-fb-allow = "1"          - nie przekierowuj tym razem (uzytkownik kliknal przycisk)
  //  asta-fb-redirected = "1"     - przyszedl tu z auto-redirectu, pokaz przycisk
  const SS_ALLOW = "asta-fb-allow";
  const SS_REDIRECTED = "asta-fb-redirected";

  let currentState = { enabled: true, disabledUntil: null };
  let feedObserver = null;
  let escapeTimer = null;
  let studyActive = false;
  let feedBlockManual = false;
  let pomoSnapshot = null;
  let studyGateShownThisLoad = false;
  let studyMessengerUrl = "";  // URL konkretnego chatu w trybie nauki

  // Przerwa Pomodoro aktywna? W czasie przerwy luzujemy blokade trybu nauki.
  // Liczymy LOKALNIE czy czas przerwy minal — blokada wraca dokladnie na 0.
  function isBreakActive() {
    if (!pomoSnapshot || pomoSnapshot.phase !== "break" || pomoSnapshot.awaitingNext) {
      return false;
    }
    if (pomoSnapshot.startedAt !== null) {
      const msLeft = (pomoSnapshot.startedAt + pomoSnapshot.baseRemainingMs) - Date.now();
      if (msLeft <= 0) return false;
    }
    return true;
  }

  // Self-timer: re-blokada dokladnie na koniec przerwy
  let breakEndTimer = null;
  function scheduleBreakEndRecheck() {
    if (breakEndTimer) { clearTimeout(breakEndTimer); breakEndTimer = null; }
    if (!pomoSnapshot || pomoSnapshot.phase !== "break" ||
        pomoSnapshot.awaitingNext || pomoSnapshot.startedAt === null) return;
    const msLeft = (pomoSnapshot.startedAt + pomoSnapshot.baseRemainingMs) - Date.now();
    if (msLeft <= 0) return;
    breakEndTimer = setTimeout(() => {
      // Przerwa skonczona → przywroc blokade FB (redirect + gate)
      if (studyActive && isPluginActive() && !isMessengerPath()) {
        studyGateShownThisLoad = false;
        maybeShowStudyGate();
        try { handlePage(); } catch (_) {}
      }
    }, msLeft + 300);
  }

  // Blokada FB:
  //  - manualna blokada feedow ZAWSZE blokuje
  //  - tryb nauki blokuje, ALE nie podczas przerwy Pomodoro
  function isBlockingActive() {
    if (feedBlockManual) return true;
    if (studyActive && !isBreakActive()) return true;
    return false;
  }

  // ====== STAN ======

  function isPluginActive() {
    if (!currentState.enabled) return false;
    if (currentState.disabledUntil && Date.now() < currentState.disabledUntil) {
      return false;
    }
    return true;
  }

  function pathClean() {
    return location.pathname.replace(/\/+$/, "") || "/";
  }

  function isHomepage() {
    return pathClean() === "/";
  }

  function isMessengerPath() {
    return location.pathname.startsWith("/messages") ||
           location.pathname.startsWith("/messenger");
  }

  function applyActiveClass() {
    if (isPluginActive()) {
      document.documentElement.classList.add("asta-active");
    } else {
      document.documentElement.classList.remove("asta-active");
      removeEscapeButton();
      stopFeedObserver();
    }
  }

  // ====== INSTANT REDIRECT NA HOMEPAGE ======

  function maybeRedirect() {
    if (!isPluginActive()) return false;
    if (isMessengerPath()) return false; // Messenger zawsze wolny

    // W trybie nauki LUB manualnej blokadzie feedow:
    //   KAZDA strona FB poza Messengerem -> redirect.
    // Poza tym: tylko homepage robi redirect (reszta jak FB Watch
    // czy konkretne posty zostaje normalna).
    const shouldRedirect = isBlockingActive() ? true : isHomepage();
    if (!shouldRedirect) return false;

    // Czy uzytkownik wlasnie kliknal "Wejdz na Facebook"? Jesli tak — wpuscic, zdjac flage.
    try {
      if (sessionStorage.getItem(SS_ALLOW) === "1") {
        sessionStorage.removeItem(SS_ALLOW);
        return false;
      }
    } catch (_) {}

    // Auto-redirect — ustaw flage zeby pokazac przycisk ewakuacyjny po stronie Messengera
    try { sessionStorage.setItem(SS_REDIRECTED, "1"); } catch (_) {}

    // W trybie nauki preferujemy konkretny chat (jesli user skonfigurowal).
    // W normalnym trybie zawsze ogolny Messenger.
    let target = DEFAULT_MESSENGER_URL;
    if (studyActive && studyMessengerUrl) {
      let u = studyMessengerUrl.trim();
      if (!/^https?:\/\//i.test(u)) u = "https://" + u;
      target = u;
    }
    location.replace(target);
    return true;
  }

  // ====== PRZYCISK EWAKUACYJNY (10 sek countdown) ======

  function showEscapeButton() {
    if (document.getElementById("asta-fb-escape")) return;
    if (!document.body) {
      setTimeout(showEscapeButton, 80);
      return;
    }

    const btn = document.createElement("div");
    btn.id = "asta-fb-escape";
    btn.innerHTML = `
      <button id="asta-fb-escape-btn">
        <span class="asta-fb-escape-icon">↗</span>
        <span class="asta-fb-escape-text">Wejdz na Facebook</span>
        <span class="asta-fb-escape-counter" id="asta-fb-escape-counter">10</span>
      </button>
    `;
    document.body.appendChild(btn);

    document.getElementById("asta-fb-escape-btn").addEventListener("click", () => {
      try { sessionStorage.setItem(SS_ALLOW, "1"); } catch (_) {}
      location.href = "https://www.facebook.com/";
    });

    // Countdown 10 -> 0, potem znika
    let left = 10;
    const counterEl = document.getElementById("asta-fb-escape-counter");
    escapeTimer = setInterval(() => {
      left--;
      if (counterEl) counterEl.textContent = String(Math.max(0, left));
      if (left <= 0) {
        clearInterval(escapeTimer);
        escapeTimer = null;
        removeEscapeButton();
      }
    }, 1000);
  }

  function removeEscapeButton() {
    if (escapeTimer) {
      clearInterval(escapeTimer);
      escapeTimer = null;
    }
    const el = document.getElementById("asta-fb-escape");
    if (el) el.remove();
  }

  // ====== UKRYWANIE SUGEROWANYCH (na wypadek gdy user wejdzie przez przycisk) ======

  const SUGGESTED_LABELS = [
    "Sugerowane dla Ciebie",
    "Sugerowane",
    "Suggested for you",
    "Reklamowane",
    "Sponsored",
    "Sponsorowane"
  ];

  function hideSuggestedInFeed() {
    if (!isPluginActive()) return;
    const articles = document.querySelectorAll('[role="article"]');
    for (const a of articles) {
      if (a.dataset.astaProcessed === "1") continue;
      a.dataset.astaProcessed = "1";
      const head = (a.textContent || "").slice(0, 400);
      if (SUGGESTED_LABELS.some(l => head.includes(l))) {
        a.style.display = "none";
      }
    }
  }

  function startFeedObserver() {
    if (feedObserver) return;
    feedObserver = new MutationObserver(() => {
      hideSuggestedInFeed();
    });
    feedObserver.observe(document.body || document.documentElement, {
      childList: true,
      subtree: true
    });
    hideSuggestedInFeed();
  }

  function stopFeedObserver() {
    if (feedObserver) {
      feedObserver.disconnect();
      feedObserver = null;
    }
  }

  // ====== GLOWNA LOGIKA ======

  function handlePage() {
    if (!isPluginActive()) {
      removeEscapeButton();
      removeStudyGate();
      stopFeedObserver();
      return;
    }

    // 1. Czy jestesmy na homepage? Jesli tak — redirect (chyba ze user kliknal "Wejdz")
    if (maybeRedirect()) return;

    // 2. Czy wlasnie trafilismy tu po auto-redirecie?
    let justRedirected = false;
    try {
      if (sessionStorage.getItem(SS_REDIRECTED) === "1") {
        sessionStorage.removeItem(SS_REDIRECTED);
        justRedirected = true;
      }
    } catch (_) {}

    // 3. Bazowy filtr feedu zawsze chodzi
    if (!isMessengerPath()) {
      startFeedObserver();
    } else {
      stopFeedObserver();
    }

    // 4. Tryb nauki — gate ma pierwszenstwo. Jesli pokazujemy gate,
    //    opozniamy escape button az gate zniknie.
    const willShowGate = studyActive && !isBreakActive() && !studyGateShownThisLoad &&
                         (isMessengerPath() || location.pathname === "/");
    maybeShowStudyGate();

    if (justRedirected) {
      if (willShowGate) {
        // Gate: 15 sek countdown + 0.4 sek fade-out
        setTimeout(() => {
          if (isPluginActive()) showEscapeButton();
        }, 15400);
      } else {
        showEscapeButton();
      }
    }
  }

  // ====== TRYB UCZENIA SIE: GATE 15 SEK ======

  function maybeShowStudyGate() {
    // Gate "ej pipo" tylko w trybie nauki i NIE podczas przerwy.
    if (!studyActive || isBreakActive()) return;
    if (studyGateShownThisLoad) return;
    // Pokazujemy tylko na Messengerze (po redirekcie) lub na FB
    if (!isMessengerPath() && location.pathname !== "/") {
      // Na innych stronach FB nie pokazujemy gate (np. konkretny post linkowany przez znajomego)
      return;
    }

    studyGateShownThisLoad = true;
    try {
      chrome.runtime.sendMessage({ type: "STUDY_LOG_VISIT", site: "facebook" });
    } catch (_) {}

    const tryShow = () => {
      if (document.body) showStudyGate();
      else setTimeout(tryShow, 80);
    };
    tryShow();
  }

  function showStudyGate() {
    if (document.getElementById("asta-study-gate")) return;
    const overlay = document.createElement("div");
    overlay.id = "asta-study-gate";
    overlay.innerHTML = `
      <div class="asta-sg-title">🎓 Ej pipo, miales sie uczyc!</div>
      <div class="asta-sg-msg">Wlaczyles tryb nauki a jednak wszedles na Messengera.<br>Czy ten chat na pewno nie poczeka?</div>
      <div class="asta-sg-countdown" id="asta-sg-count">15</div>
      <div class="asta-sg-hint">Messenger odblokuje sie po odliczeniu do zera.</div>
    `;
    document.body.appendChild(overlay);

    let left = 15;
    const countEl = document.getElementById("asta-sg-count");
    const interval = setInterval(() => {
      left--;
      if (countEl) countEl.textContent = String(Math.max(0, left));
      if (left <= 0) {
        clearInterval(interval);
        const el = document.getElementById("asta-study-gate");
        if (el) {
          el.classList.add("asta-sg-fading");
          setTimeout(() => el.remove(), 400);
        }
      }
    }, 1000);
  }

  function removeStudyGate() {
    const el = document.getElementById("asta-study-gate");
    if (el) el.remove();
  }

  function loadStudyMode() {
    chrome.storage.local.get([STUDY_KEY, STUDY_FB_URL_KEY, FEED_BLOCK_KEY, POMO_KEY], (res) => {
      const s = res[STUDY_KEY];
      studyActive = !!(s && s.active);
      studyMessengerUrl = res[STUDY_FB_URL_KEY] || "";
      feedBlockManual = !!res[FEED_BLOCK_KEY];
      pomoSnapshot = res[POMO_KEY] || null;
      if (isBlockingActive() && isPluginActive()) maybeShowStudyGate();
      // Manualna blokada: handlePage przy najblizszym uruchomieniu wymusi redirect
      if (feedBlockManual && isPluginActive() && !studyActive) {
        try { handlePage(); } catch (_) {}
      }
      scheduleBreakEndRecheck();
    });
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;

    if (changes[STUDY_FB_URL_KEY]) {
      studyMessengerUrl = changes[STUDY_FB_URL_KEY].newValue || "";
    }

    const wasBlocking = isBlockingActive();

    if (changes[STUDY_KEY]) {
      const newVal = changes[STUDY_KEY].newValue;
      studyActive = !!(newVal && newVal.active);
    }
    if (changes[FEED_BLOCK_KEY]) {
      feedBlockManual = !!changes[FEED_BLOCK_KEY].newValue;
    }
    if (changes[POMO_KEY]) {
      pomoSnapshot = changes[POMO_KEY].newValue || null;
      scheduleBreakEndRecheck();
    }

    const nowBlocking = isBlockingActive();

    // Gate "ej pipo" pojawia sie gdy blokada wchodzi w zycie (start nauki
    // lub koniec przerwy). Znika gdy blokada schodzi (przerwa / koniec nauki).
    if (!wasBlocking && nowBlocking && !isMessengerPath() && isPluginActive()) {
      studyGateShownThisLoad = false;
      maybeShowStudyGate();
      try { handlePage(); } catch (_) {}
    }
    if (wasBlocking && !nowBlocking) {
      removeStudyGate();
    }
  });

  loadStudyMode();

  // ====== NAWIGACJA SPA ======

  let lastUrl = location.href;
  function checkUrlChange() {
    if (location.href !== lastUrl) {
      lastUrl = location.href;
      handlePage();
    }
  }
  setInterval(checkUrlChange, 500);

  // ====== START ======

  function loadStateAndApply() {
    // Czytamy WSZYSTKO co potrzeba w jednym zapytaniu — zeby maybeRedirect()
    // nie wystartowal z pustym studyMessengerUrl gdy tryb nauki jest aktywny.
    chrome.storage.local.get([STORAGE_KEY, STUDY_KEY, STUDY_FB_URL_KEY, FEED_BLOCK_KEY], (res) => {
      const stored = res[STORAGE_KEY];
      if (stored && typeof stored === "object") {
        currentState = {
          enabled: stored.enabled !== false,
          disabledUntil: stored.disabledUntil || null
        };
      }
      const studyState = res[STUDY_KEY];
      studyActive = !!(studyState && studyState.active);
      studyMessengerUrl = res[STUDY_FB_URL_KEY] || "";
      feedBlockManual = !!res[FEED_BLOCK_KEY];
      applyActiveClass();
      handlePage();
    });
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes[STORAGE_KEY]) return;
    const newVal = changes[STORAGE_KEY].newValue;
    if (newVal) {
      currentState = {
        enabled: newVal.enabled !== false,
        disabledUntil: newVal.disabledUntil || null
      };
    }
    applyActiveClass();
    handlePage();
  });

  loadStateAndApply();

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", handlePage);
  } else {
    handlePage();
  }
})();
