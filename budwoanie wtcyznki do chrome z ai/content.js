/*
  content.js — wstrzykiwany do kazdej strony YouTube
  Odpowiada za:
   1. Dodawanie/usuwanie klasy 'asta-active' na <html> (wlacza reguly z content.css)
   2. Pokazywanie nakladki blokujacej na /shorts/XYZ
   3. Dodawanie przycisku "Odtworz ponownie"
   4. Blokowanie przewijania do nastepnego Shorta
   5. Reagowanie na zmiany stanu (gdy user klika w popupie)
   6. Obsluge nawigacji wewnatrz YT (SPA — bez przeladowania strony)
*/

(() => {
  "use strict";

  const STORAGE_KEY = "astaState";
  const STATS_KEY = "astaStats";
  const GRAYSCALE_KEY = "astaGrayscale";
  const BLOCKSKIP_KEY = "astaBlockSkip";

  let grayscaleEnabled = false;
  let blockSkipEnabled = false;
  let skipBlockerAttached = false;

  // ====== STAN WTYCZKI ======
  // Stan zapisany w chrome.storage.local ma forme:
  // { enabled: true, disabledUntil: null }
  // lub { enabled: false, disabledUntil: 1700000000000 } (timestamp w ms)

  let currentState = { enabled: true, disabledUntil: null };
  let currentStats = null; // cache statystyk
  let watchedShortId = null; // id Shorta ktory uzytkownik aktywnie ogląda
  let overlayShownForId = null; // id Shorta dla ktorego wlasnie pokazujemy nakladke
  let lastBlockedBumpAt = 0; // debounce dla licznika zablokowanych scrolli

  // ====== "DUMB SCROLL" TIMER ======
  // Liczy ile sekund jestes na Shortcie po odblokowaniu.
  // Po przekroczeniu progu pokazuje zegar z napisem zeby Cie ocknac.
  const DUMB_SCROLL_THRESHOLD_MS = 90_000; // 1 min 30 s — zmien jesli za krotko/dlugo
  const DUMB_SCROLL_TICK_MS = 1000;
  let dumbScrollStartedAt = 0;
  let dumbScrollTickInterval = null;
  let dumbScrollWarningShown = false;

  // ====== POMOCNICZE ======

  function isPluginActive() {
    if (!currentState.enabled) return false;
    if (currentState.disabledUntil && Date.now() < currentState.disabledUntil) {
      return false;
    }
    return true;
  }

  function applyActiveClass() {
    if (isPluginActive()) {
      document.documentElement.classList.add("asta-active");
    } else {
      document.documentElement.classList.remove("asta-active");
      removeOverlay();
      removeReplayButton();
      document.documentElement.classList.remove("asta-locked-shorts");
      document.documentElement.classList.remove("asta-home-blank");
      document.documentElement.classList.remove("asta-grayscale");
      stopDumbScrollTimer();
    }
    applyHomeBlank();
    applyGrayscale();
    applySkipBlocker();
  }

  // ====== EXTRAS: SZARE MINIATURKI ======

  function applyGrayscale() {
    if (grayscaleEnabled && isPluginActive()) {
      document.documentElement.classList.add("asta-grayscale");
    } else {
      document.documentElement.classList.remove("asta-grayscale");
    }
  }

  // ====== EXTRAS: BLOKADA SKIPOWANIA STRZALKAMI / J / L ======

  function isTypingTarget(el) {
    if (!el) return false;
    const tag = (el.tagName || "").toLowerCase();
    if (tag === "input" || tag === "textarea") return true;
    if (el.isContentEditable) return true;
    // YouTube ma comment box jako <yt-formatted-string> z contenteditable
    let p = el;
    for (let i = 0; i < 4 && p; i++) {
      if (p.isContentEditable) return true;
      p = p.parentElement;
    }
    return false;
  }

  function blockSkipKey(e) {
    // Tylko na stronie /watch/ — bo tylko tam YT przechwytuje strzalki
    // jako skip. Na home/search/innych: zostawiamy bez ruszania (nawigacja).
    if (!location.pathname.startsWith("/watch")) return;
    // Nie blokuj kombinacji z modyfikatorami (Alt+strzalka = wstecz w
    // przegladarce, Ctrl+strzalka, Shift+strzalka, itd.)
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (isTypingTarget(e.target)) return;
    const k = e.key;
    if (k === "ArrowLeft" || k === "ArrowRight" ||
        k === "j" || k === "J" || k === "l" || k === "L") {
      e.preventDefault();
      e.stopPropagation();
    }
  }

  function applySkipBlocker() {
    const shouldBlock = blockSkipEnabled && isPluginActive();
    if (shouldBlock && !skipBlockerAttached) {
      document.addEventListener("keydown", blockSkipKey, true);
      skipBlockerAttached = true;
    } else if (!shouldBlock && skipBlockerAttached) {
      document.removeEventListener("keydown", blockSkipKey, true);
      skipBlockerAttached = false;
    }
  }

  // Ladowanie ustawien extras + reakcja na zmiany ze storage
  chrome.storage.local.get([GRAYSCALE_KEY, BLOCKSKIP_KEY], (res) => {
    grayscaleEnabled = !!res[GRAYSCALE_KEY];
    blockSkipEnabled = !!res[BLOCKSKIP_KEY];
    applyGrayscale();
    applySkipBlocker();
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes[GRAYSCALE_KEY]) {
      grayscaleEnabled = !!changes[GRAYSCALE_KEY].newValue;
      applyGrayscale();
    }
    if (changes[BLOCKSKIP_KEY]) {
      blockSkipEnabled = !!changes[BLOCKSKIP_KEY].newValue;
      applySkipBlocker();
    }
  });

  // ====== PUSTE "WSZYSTKO" NA STRONIE GLOWNEJ YT ======
  // Gdy na home page i wybrany chip to "Wszystko" / "All" — chowamy siatke filmow.
  // Inne chipy (Muzyka, Gry, Podcasty, Animacja, etc.) dzialaja normalnie.

  function isHomePage() {
    return location.pathname === "/" || location.pathname === "";
  }

  function getSelectedChipText() {
    const chips = document.querySelectorAll(
      "ytd-feed-filter-chip-bar-renderer yt-chip-cloud-chip-renderer, " +
      "yt-chip-cloud-chip-renderer"
    );
    for (const c of chips) {
      const isSelected =
        c.hasAttribute("selected") ||
        c.getAttribute("aria-selected") === "true" ||
        c.matches('[chip-shape-active]') ||
        !!c.querySelector('[aria-selected="true"]');
      if (isSelected) return (c.textContent || "").trim();
    }
    return null;
  }

  function applyHomeBlank() {
    if (!isPluginActive() || !isHomePage()) {
      document.documentElement.classList.remove("asta-home-blank");
      return;
    }
    const sel = getSelectedChipText();
    // Brak chip-bara (jeszcze sie nie zaladowal) -> traktuj jak "Wszystko"
    if (!sel || sel === "Wszystko" || sel === "All") {
      document.documentElement.classList.add("asta-home-blank");
    } else {
      document.documentElement.classList.remove("asta-home-blank");
    }
  }

  // YT nie zmienia URL gdy klikasz chip, wiec sprawdzamy co 600 ms
  setInterval(() => {
    if (isHomePage()) applyHomeBlank();
  }, 600);

  // ====== FOCUS MODE (tryb skupienia) ======
  // Przycisk obok "+ Utworz". Po 10 sek bez ruchu, gdy odtwarzasz wideo,
  // wjezdza czarna nakladka z grafika. Ruch / klik / klawisz -> nakladka znika.

  const FOCUS_KEY = "astaFocusMode";
  const FOCUS_DELAY_MS = 5_000;

  let focusEnabled = false;
  let focusOverlayShown = false;
  let focusIdleTimer = null;
  let focusVideoRef = null;
  let lastFocusActivityAt = 0;
  let focusJustToggledUntil = 0; // okno w ktorym ignorujemy ruch myszy po kliku

  // Wektorowa sylwetka — ludek z otwarta ksiazka. Mocniej zaokraglone ramiona,
  // wieksza glowa, wyrazniejsze "skrzydla" body schodzace do rogow ksiazki.
  // Kolor #666 — szary, zeby nie bil po oczach na czarnym tle.
  const FOCUS_SVG = `<svg viewBox="0 0 200 200" xmlns="http://www.w3.org/2000/svg" fill="#666">
    <circle cx="100" cy="36" r="26"/>
    <path d="M 78 70 C 75 74 60 84 50 100 L 28 176 L 172 176 L 150 100 C 140 84 125 74 122 70 Z"/>
    <path d="M 30 130 L 100 110 L 170 130 L 170 166 L 100 148 L 30 166 Z" fill="#0a0a0a"/>
    <path d="M 38 134 L 96 118 L 96 153 L 38 162 Z"/>
    <path d="M 162 134 L 104 118 L 104 153 L 162 162 Z"/>
  </svg>`;

  function loadFocusMode() {
    try {
      chrome.storage.local.get([FOCUS_KEY], (res) => {
        focusEnabled = !!res[FOCUS_KEY];
        updateFocusButton();
        if (focusEnabled) startFocusWatching();
      });
    } catch (_) {}
  }

  function toggleFocusMode() {
    focusEnabled = !focusEnabled;
    try { chrome.storage.local.set({ [FOCUS_KEY]: focusEnabled }); } catch (_) {}
    updateFocusButton();
    if (focusEnabled) {
      startFocusWatching();
      showFocusToast("🎧 Focus mode ON — za 3 sek");
      // Overlay pokazuje sie 3 sek po klikniecu — zdazysz wycofac reke.
      // Maska 1.5 sek od pojawienia sie overlayu, zeby przypadkowy klik
      // tuz po pojawieniu nie wywolal zrecznosciowki.
      setTimeout(() => {
        if (focusEnabled) {
          focusJustToggledUntil = Date.now() + 1500;
          showFocusOverlay(true);
        }
      }, 3000);
    } else {
      stopFocusWatching();
      hideFocusOverlay();
      showFocusToast("Focus mode OFF");
    }
  }

  function tryInjectFocusButton() {
    if (document.getElementById("asta-focus-btn")) return true;

    const create =
      document.querySelector('button[aria-label*="Utwórz"]') ||
      document.querySelector('button[aria-label*="Utworz"]') ||
      document.querySelector('button[aria-label="Create"]') ||
      document.querySelector('a[aria-label*="Utwórz"]') ||
      document.querySelector('a[aria-label="Create"]');

    if (!create) return false;

    const container = create.closest(
      "ytd-topbar-menu-button-renderer, ytd-button-renderer, yt-button-shape"
    ) || create.parentElement;
    if (!container || !container.parentElement) return false;

    const btn = document.createElement("button");
    btn.id = "asta-focus-btn";
    btn.title = "Tryb skupienia — chowa obraz 10s po starcie odtwarzania. Klik = wlacz/wylacz.";
    btn.innerHTML = `<span class="asta-focus-icon">🎧</span><span class="asta-focus-label">Focus</span>`;
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      toggleFocusMode();
    });

    container.parentElement.insertBefore(btn, container);
    updateFocusButton();
    return true;
  }

  function updateFocusButton() {
    const btn = document.getElementById("asta-focus-btn");
    if (!btn) return;
    if (focusEnabled) btn.classList.add("asta-focus-on");
    else btn.classList.remove("asta-focus-on");
  }

  function startFocusWatching() {
    attachVideoListener();
    document.addEventListener("mousemove", onMouseMove, true);
    document.addEventListener("click", onClickAnywhere, true);
    document.addEventListener("keydown", onKey, true);
  }

  function stopFocusWatching() {
    detachVideoListener();
    document.removeEventListener("mousemove", onMouseMove, true);
    document.removeEventListener("click", onClickAnywhere, true);
    document.removeEventListener("keydown", onKey, true);
    cancelFocusTimer();
    cleanupDragChallenge();
  }

  function attachVideoListener() {
    const v = document.querySelector("video");
    if (v === focusVideoRef) return;
    detachVideoListener();
    if (v) {
      focusVideoRef = v;
      v.addEventListener("play", scheduleFocusOverlay);
      v.addEventListener("pause", onVideoPause);
      if (!v.paused) scheduleFocusOverlay();
    } else if (focusEnabled) {
      setTimeout(attachVideoListener, 1500);
    }
  }

  function detachVideoListener() {
    if (focusVideoRef) {
      focusVideoRef.removeEventListener("play", scheduleFocusOverlay);
      focusVideoRef.removeEventListener("pause", onVideoPause);
      focusVideoRef = null;
    }
  }

  function onVideoPause() {
    cancelFocusTimer();
    if (focusOverlayShown) hideFocusOverlay();
  }

  function scheduleFocusOverlay() {
    cancelFocusTimer();
    if (!focusEnabled) return;
    focusIdleTimer = setTimeout(showFocusOverlay, FOCUS_DELAY_MS);
  }

  function cancelFocusTimer() {
    if (focusIdleTimer) {
      clearTimeout(focusIdleTimer);
      focusIdleTimer = null;
    }
  }

  function resetIdleTimer() {
    const now = Date.now();
    if (now < focusJustToggledUntil) return;
    if (now - lastFocusActivityAt < 200) return;
    lastFocusActivityAt = now;
    if (focusEnabled && focusVideoRef && !focusVideoRef.paused) {
      scheduleFocusOverlay();
    }
  }

  function onMouseMove() {
    // Ruch myszka NIE zdejmuje overlayu — tylko resetuje timer 5s
    // gdy overlay jest schowany.
    if (focusOverlayShown) return;
    resetIdleTimer();
  }

  function onKey() {
    // Klawisz tez nie zdejmuje overlayu — tylko reset timera gdy schowany.
    if (focusOverlayShown) return;
    resetIdleTimer();
  }

  function onClickAnywhere(e) {
    // Klik podczas pokazanego overlayu — od razu zamykamy.
    // Maska 1.5 sek po wlaczeniu trybu chroni przed klikiem-z-rozpedu.
    if (focusOverlayShown) {
      e.preventDefault();
      e.stopPropagation();
      if (Date.now() >= focusJustToggledUntil) {
        hideFocusOverlay();
      }
      return;
    }
    resetIdleTimer();
  }

  // Stub-y na wypadek gdyby cos jeszcze wolalo cleanupDragChallenge
  // (np. hideFocusOverlay z poprzedniego kodu).
  function cleanupDragChallenge() { /* drag-game wycofany */ }

  function showFocusOverlay(force = false) {
    if (focusOverlayShown) return;
    if (!focusEnabled) return;
    // Auto-trigger (po 10 sek) — tylko gdy gra wideo.
    // Manualny klik (force=true) — pokazuje zawsze.
    if (!force && focusVideoRef && focusVideoRef.paused) return;

    const overlay = document.createElement("div");
    overlay.id = "asta-focus-overlay";
    overlay.innerHTML = `
      <div class="asta-focus-art">${FOCUS_SVG}</div>
      <div class="asta-focus-msg">Skup sie. Muzyka leci dalej.</div>
      <div class="asta-focus-hint">Klik gdziekolwiek zeby wrocic</div>
    `;
    document.body.appendChild(overlay);
    focusOverlayShown = true;
  }

  function hideFocusOverlay() {
    cleanupDragChallenge();
    const o = document.getElementById("asta-focus-overlay");
    if (o) {
      o.classList.add("asta-fading");
      setTimeout(() => { if (o.parentNode) o.remove(); }, 250);
    }
    focusOverlayShown = false;
  }

  function showFocusToast(text) {
    let t = document.getElementById("asta-focus-toast");
    if (!t) {
      t = document.createElement("div");
      t.id = "asta-focus-toast";
      document.body && document.body.appendChild(t);
    }
    t.textContent = text;
    t.style.opacity = "1";
    clearTimeout(t._timer);
    t._timer = setTimeout(() => { t.style.opacity = "0"; }, 2200);
  }

  // YT to SPA — top bar moze sie re-renderowac przy nawigacji.
  // Probujemy wstrzyknac przycisk co 1.5s, jesli go nie ma.
  setInterval(() => {
    tryInjectFocusButton();
  }, 1500);

  // Pierwsza proba zaraz po starcie
  loadFocusMode();
  tryInjectFocusButton();

  function getCurrentShortId() {
    const m = location.pathname.match(/^\/shorts\/([A-Za-z0-9_-]+)/);
    return m ? m[1] : null;
  }

  // ====== STATYSTYKI ======

  function bumpStat(kind) {
    // Wysylamy do background.js — to on ma logike resetu o polnocy
    try {
      chrome.runtime.sendMessage({ type: "STATS_BUMP", kind }, (res) => {
        if (res?.stats) {
          currentStats = res.stats;
          updateStatsInOverlay();
        }
      });
    } catch (_) {}
  }

  function loadStats() {
    try {
      chrome.runtime.sendMessage({ type: "STATS_GET" }, (res) => {
        if (res?.stats) {
          currentStats = res.stats;
          updateStatsInOverlay();
        }
      });
    } catch (_) {}
  }

  // ====== DUMB SCROLL TIMER ======

  function startDumbScrollTimer() {
    if (dumbScrollTickInterval) return; // juz leci
    dumbScrollStartedAt = Date.now();
    dumbScrollWarningShown = false;
    dumbScrollTickInterval = setInterval(tickDumbScroll, DUMB_SCROLL_TICK_MS);
  }

  function stopDumbScrollTimer() {
    if (dumbScrollTickInterval) {
      clearInterval(dumbScrollTickInterval);
      dumbScrollTickInterval = null;
    }
    dumbScrollStartedAt = 0;
    dumbScrollWarningShown = false;
    removeDumbScrollWarning();
  }

  function tickDumbScroll() {
    if (!dumbScrollStartedAt) return;
    const elapsed = Date.now() - dumbScrollStartedAt;

    // Jeszcze przed progiem — po cichu liczymy, nic nie pokazujemy
    if (elapsed < DUMB_SCROLL_THRESHOLD_MS) return;

    // Przekroczony prog — pokaz / aktualizuj zegar
    if (!dumbScrollWarningShown) {
      showDumbScrollWarning(elapsed);
      dumbScrollWarningShown = true;
    } else {
      updateDumbScrollClock(elapsed);
    }
  }

  function formatElapsed(ms) {
    const total = Math.floor(ms / 1000);
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }

  function showDumbScrollWarning(elapsedMs) {
    if (document.getElementById("asta-dumb-scroll")) return;

    const box = document.createElement("div");
    box.id = "asta-dumb-scroll";
    box.innerHTML = `
      <div class="asta-ds-clock">🕐 <span id="asta-ds-time">${formatElapsed(elapsedMs)}</span></div>
      <div class="asta-ds-msg">Stary, no co Ty robisz?<br>Ogarnij sie.</div>
      <button class="asta-ds-close" id="asta-ds-close" title="Schowaj (czas dalej leci)">×</button>
    `;
    if (document.body) document.body.appendChild(box);

    const closeBtn = document.getElementById("asta-ds-close");
    if (closeBtn) {
      closeBtn.addEventListener("click", () => {
        const el = document.getElementById("asta-dumb-scroll");
        if (el) el.classList.add("asta-ds-hidden");
      });
    }
  }

  function updateDumbScrollClock(elapsedMs) {
    const t = document.getElementById("asta-ds-time");
    if (t) t.textContent = formatElapsed(elapsedMs);
  }

  function removeDumbScrollWarning() {
    const el = document.getElementById("asta-dumb-scroll");
    if (el) el.remove();
  }

  function updateStatsInOverlay() {
    const box = document.getElementById("asta-stats-line");
    if (!box || !currentStats) return;
    const w = currentStats.today.watched;
    const b = currentStats.today.blocked;
    box.textContent = `Dzis: ${w} ${w === 1 ? "Short obejrzany" : "Shortow obejrzanych"}, ${b} zablokowanych prob scrolla.`;
  }

  // ====== NAKLADKA NA SHORTA ======

  function showOverlay(shortId) {
    if (document.getElementById("asta-shorts-overlay")) return;

    const overlay = document.createElement("div");
    overlay.id = "asta-shorts-overlay";
    overlay.innerHTML = `
      <div class="asta-title">⚔️ To jest YouTube Short</div>
      <div class="asta-subtitle">
        Wtyczka <b>Asta Blokuje Shortsy</b> przechwycila ten link.
        Pamietaj o swoich celach — Shortsy potrafia zjesc godziny.
      </div>
      <div class="asta-quote">
        "My magic is never giving up." — Asta
      </div>
      <div id="asta-stats-line" class="asta-stats-line">Sprawdzam statystyki...</div>
      <div class="asta-buttons">
        <button id="asta-watch-one">OK, obejrzyjmy go (tylko ten jeden)</button>
        <button id="asta-go-back" class="asta-secondary">Wracam, dzieki za przypomnienie</button>
      </div>
      <div class="asta-hint">
        Chcesz tymczasowo wylaczyc wtyczke? Kliknij w jej ikonke w prawym gornym rogu Chrome
        (obok paska adresu). W okienku jest suwak <code>5 min — 4h</code>
        i przycisk <code>Wylacz na sztywno</code>.
      </div>
    `;

    document.body.appendChild(overlay);
    overlayShownForId = shortId;
    loadStats();

    // Zatrzymaj wideo w tle, zeby nie leciala muzyka pod nakladka
    pauseAllVideos();

    document.getElementById("asta-watch-one").addEventListener("click", () => {
      watchedShortId = shortId;
      bumpStat("watched");
      removeOverlay();
      document.documentElement.classList.add("asta-locked-shorts");
      // Wystartuj wideo gdy ono juz istnieje
      setTimeout(playMainVideo, 200);
      ensureReplayButton();
      setupScrollLock();
      startDumbScrollTimer();
    });

    document.getElementById("asta-go-back").addEventListener("click", () => {
      if (history.length > 1) {
        history.back();
      } else {
        location.href = "https://www.youtube.com/";
      }
    });
  }

  function removeOverlay() {
    const o = document.getElementById("asta-shorts-overlay");
    if (o) o.remove();
    overlayShownForId = null;
  }

  function pauseAllVideos() {
    document.querySelectorAll("video").forEach(v => {
      try { v.pause(); } catch (_) {}
    });
  }

  function playMainVideo() {
    const v = document.querySelector("video");
    if (v) {
      try { v.play(); } catch (_) {}
    }
  }

  // ====== PRZYCISK "ODTWORZ PONOWNIE" ======

  function ensureReplayButton() {
    if (document.getElementById("asta-replay-button")) return;

    const btn = document.createElement("button");
    btn.id = "asta-replay-button";
    btn.textContent = "🔄 Odtworz ponownie";
    btn.title = "Resetuje Shorta do poczatku — bez koniecznosci scrollowania";

    btn.addEventListener("click", () => {
      const v = document.querySelector("video");
      if (v) {
        v.currentTime = 0;
        v.play().catch(() => {});
      }
    });

    document.body.appendChild(btn);
  }

  function removeReplayButton() {
    const b = document.getElementById("asta-replay-button");
    if (b) b.remove();
  }

  // ====== BLOKADA SCROLLA DO NASTEPNEGO SHORTA ======

  let scrollLockHandlers = null;

  function setupScrollLock() {
    if (scrollLockHandlers) return; // juz zalozone

    // Blokujemy:
    //  - klawisz strzalki w dol/gore w obszarze /shorts/
    //  - scroll wheel
    //  - swipe (touch)
    //  - przycisk "Nastepny" YouTube
    const blockKey = (e) => {
      if (!location.pathname.startsWith("/shorts/")) return;
      const blockedKeys = ["ArrowDown", "ArrowUp", "PageDown", "PageUp", "j", "k"];
      if (blockedKeys.includes(e.key)) {
        e.stopPropagation();
        e.preventDefault();
        showLockToast();
      }
    };

    const blockWheel = (e) => {
      if (!location.pathname.startsWith("/shorts/")) return;
      e.stopPropagation();
      e.preventDefault();
      if (Math.abs(e.deltaY) > 30) showLockToast();
    };

    document.addEventListener("keydown", blockKey, true);
    document.addEventListener("wheel", blockWheel, { capture: true, passive: false });

    scrollLockHandlers = { blockKey, blockWheel };
  }

  function teardownScrollLock() {
    if (!scrollLockHandlers) return;
    document.removeEventListener("keydown", scrollLockHandlers.blockKey, true);
    document.removeEventListener("wheel", scrollLockHandlers.blockWheel, { capture: true });
    scrollLockHandlers = null;
  }

  let toastTimer = null;
  function showLockToast() {
    // Debounce licznika: jedna "proba scrolla" liczy sie maks raz na 1.2 sek
    // (bo touchpad/mysz generuje dziesiatki eventow wheel na jedno przesuniecie)
    const now = Date.now();
    if (now - lastBlockedBumpAt > 1200) {
      lastBlockedBumpAt = now;
      bumpStat("blocked");
    }

    let toast = document.getElementById("asta-lock-toast");
    if (!toast) {
      toast = document.createElement("div");
      toast.id = "asta-lock-toast";
      toast.textContent = "Nastepny Short zablokowany. Uzyj przycisku \"Odtworz ponownie\".";
      Object.assign(toast.style, {
        position: "fixed",
        top: "24px",
        left: "50%",
        transform: "translateX(-50%)",
        background: "rgba(0,0,0,0.85)",
        color: "#fff",
        padding: "12px 20px",
        borderRadius: "8px",
        fontSize: "14px",
        zIndex: "2147483647",
        fontFamily: "-apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif",
        pointerEvents: "none"
      });
      document.body.appendChild(toast);
    }
    toast.style.opacity = "1";
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toast.style.opacity = "0"; toast.style.transition = "opacity 0.4s"; }, 1800);
  }

  // ====== LOGIKA STRONY /shorts/ ======

  function handleShortsPage() {
    const shortId = getCurrentShortId();

    if (!shortId) {
      // Wyszli ze strony Shortsa
      removeOverlay();
      removeReplayButton();
      teardownScrollLock();
      document.documentElement.classList.remove("asta-locked-shorts");
      watchedShortId = null;
      stopDumbScrollTimer();
      return;
    }

    // Jestesmy na /shorts/<shortId>
    if (!isPluginActive()) {
      // wtyczka wylaczona — nic nie robimy
      removeOverlay();
      removeReplayButton();
      teardownScrollLock();
      return;
    }

    if (watchedShortId === shortId) {
      // ten konkretny Short zostal juz odblokowany przez usera
      ensureReplayButton();
      return;
    }

    // Pokaz nakladke jesli jeszcze nie pokazana
    if (overlayShownForId !== shortId) {
      removeOverlay();
      // poczekaj az <body> bedzie istnial
      const tryShow = () => {
        if (document.body) showOverlay(shortId);
        else setTimeout(tryShow, 50);
      };
      tryShow();
    }
  }

  // ====== OBSLUGA ZMIANY URL (YT to SPA) ======

  let lastUrl = location.href;

  function checkUrlChange() {
    if (location.href !== lastUrl) {
      lastUrl = location.href;
      onNavigated();
    }
  }

  function onNavigated() {
    // Gdy user przeszedl gdzie indziej, sprzatamy
    if (!location.pathname.startsWith("/shorts/")) {
      removeOverlay();
      removeReplayButton();
      teardownScrollLock();
      document.documentElement.classList.remove("asta-locked-shorts");
      watchedShortId = null;
      stopDumbScrollTimer();
      return;
    }
    // Inny Short niz dotychczas odblokowany?
    const newId = getCurrentShortId();
    if (newId !== watchedShortId) {
      watchedShortId = null;
      removeReplayButton();
      stopDumbScrollTimer();
    }
    handleShortsPage();
  }

  // YT odpala wlasny event przy zakonczonej nawigacji
  window.addEventListener("yt-navigate-finish", onNavigated);
  // Fallback: periodic check (na wypadek gdyby event nie zadzialal)
  setInterval(checkUrlChange, 500);

  // ====== KOMUNIKACJA Z POPUPEM I BACKGROUND ======

  function loadStateAndApply() {
    chrome.storage.local.get([STORAGE_KEY], (res) => {
      const stored = res[STORAGE_KEY];
      if (stored && typeof stored === "object") {
        currentState = {
          enabled: stored.enabled !== false,
          disabledUntil: stored.disabledUntil || null
        };
      }
      applyActiveClass();
      handleShortsPage();
    });
  }

  // Reaguj na zmiany stanu na zywo (gdy user kliknie w popupie)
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
    handleShortsPage();
  });

  // ====== START ======

  loadStateAndApply();

  // Na wypadek gdyby strona zostala wczytana z URL /shorts/ od razu
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", handleShortsPage);
  } else {
    handleShortsPage();
  }
})();
