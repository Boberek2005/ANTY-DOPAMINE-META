/*
  ig-content.js — wersja "delikatna".

  Nie ma juz nakladki ani blokady scrolla. Wtyczka tylko ukrywa konkretne
  4 rzeczy zaznaczone przez uzytkownika:
    1. Karuzela Stories u gory feedu
    2. Zakladki "Dla Ciebie" / "Obserwowani"
    3. Posty oznaczone "Propozycje dla Ciebie" w feedzie
    4. Prawy panel "Propozycje dla Ciebie" (follow-suggestions)

  IG ma chaotyczne klasy CSS, wiec lapiemy po aria-label, role, href i tekstach.
  Glowne narzedzie: MutationObserver + dopasowanie po tekscie.
*/

(() => {
  "use strict";

  const STORAGE_KEY = "astaState";
  const STUDY_KEY = "astaStudy";
  const FEED_BLOCK_KEY = "astaFeedBlockManual";
  const POMO_KEY = "astaPomoSnapshot";

  let currentState = { enabled: true, disabledUntil: null };
  let observer = null;
  let scrollLockHandlers = null;
  let lastToastAt = 0;
  let studyActive = false;
  let feedBlockManual = false;
  let pomoSnapshot = null;
  let studyGateShownThisLoad = false;

  // Przerwa Pomodoro aktywna? (faza break, jeszcze nie zakonczona)
  // W czasie przerwy luzujemy blokade trybu nauki — mozesz wejsc na IG.
  // Liczymy LOKALNIE czy czas przerwy juz minal — zeby blokada wrocila
  // dokladnie w momencie zejscia do 0, nie czekajac na zapis z background.
  function isBreakActive() {
    if (!pomoSnapshot || pomoSnapshot.phase !== "break" || pomoSnapshot.awaitingNext) {
      return false;
    }
    // Przerwa leci → sprawdz czy czas juz nie minal
    if (pomoSnapshot.startedAt !== null) {
      const msLeft = (pomoSnapshot.startedAt + pomoSnapshot.baseRemainingMs) - Date.now();
      if (msLeft <= 0) return false; // przerwa de-facto skonczona → blokuj
    }
    return true;
  }

  // Self-timer: gdy przerwa leci, zaplanuj re-blokade dokladnie na jej koniec
  let breakEndTimer = null;
  function scheduleBreakEndRecheck() {
    if (breakEndTimer) { clearTimeout(breakEndTimer); breakEndTimer = null; }
    if (!pomoSnapshot || pomoSnapshot.phase !== "break" ||
        pomoSnapshot.awaitingNext || pomoSnapshot.startedAt === null) return;
    const msLeft = (pomoSnapshot.startedAt + pomoSnapshot.baseRemainingMs) - Date.now();
    if (msLeft <= 0) return;
    breakEndTimer = setTimeout(() => {
      // Przerwa wlasnie sie skonczyla → przywroc blokade trybu nauki
      if (studyActive && isPluginActive()) {
        studyGateShownThisLoad = false;
        maybeShowStudyGate();
      }
    }, msLeft + 300);
  }

  // "Tryb blokady aktywny":
  //  - manualna blokada feedow ZAWSZE blokuje (swiadoma decyzja usera)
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

  function isReelsPath() {
    const p = pathClean();
    return p.startsWith("/reels") || p.startsWith("/reel/");
  }

  function isExplorePath() {
    return pathClean().startsWith("/explore");
  }

  function isHomePath() {
    return pathClean() === "/";
  }

  // ====== BLOKADA SCROLLA NA HOME ======
  // Pozwalamy zobaczyc pierwsze ~400px (czyli kółka stories + pierwszy post)
  // potem blok.

  function setupHomeScrollLock() {
    if (scrollLockHandlers) return;

    const THRESHOLD = 400; // px od gory mozna scrollowac

    const blockWheel = (e) => {
      if (!isHomePath() || !isPluginActive()) return;
      const y = window.scrollY || document.documentElement.scrollTop;
      if (e.deltaY > 0 && y + e.deltaY > THRESHOLD) {
        e.preventDefault();
        e.stopPropagation();
        showScrollToast();
      }
    };

    const blockKey = (e) => {
      if (!isHomePath() || !isPluginActive()) return;
      const blocked = ["PageDown", "End", "ArrowDown", " "];
      const y = window.scrollY || document.documentElement.scrollTop;
      if (blocked.includes(e.key) && y >= THRESHOLD) {
        e.preventDefault();
        e.stopPropagation();
        showScrollToast();
      }
    };

    document.addEventListener("wheel", blockWheel, { capture: true, passive: false });
    document.addEventListener("keydown", blockKey, true);
    scrollLockHandlers = { blockWheel, blockKey };
  }

  function teardownHomeScrollLock() {
    if (!scrollLockHandlers) return;
    document.removeEventListener("wheel", scrollLockHandlers.blockWheel, { capture: true });
    document.removeEventListener("keydown", scrollLockHandlers.blockKey, true);
    scrollLockHandlers = null;
  }

  function showScrollToast() {
    const now = Date.now();
    if (now - lastToastAt < 1500) return;
    lastToastAt = now;

    let toast = document.getElementById("asta-ig-scroll-toast");
    if (!toast) {
      toast = document.createElement("div");
      toast.id = "asta-ig-scroll-toast";
      Object.assign(toast.style, {
        position: "fixed",
        top: "20px",
        left: "50%",
        transform: "translateX(-50%)",
        background: "rgba(15, 0, 0, 0.92)",
        color: "#fff",
        padding: "10px 18px",
        borderRadius: "10px",
        fontSize: "13px",
        fontWeight: "600",
        zIndex: "2147483647",
        fontFamily: "-apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif",
        pointerEvents: "none",
        border: "1px solid rgba(255, 77, 140, 0.4)",
        transition: "opacity 0.4s"
      });
      toast.textContent = "Wystarczy. Idz na profil osoby ktora Cie interesuje.";
      document.body.appendChild(toast);
    }
    toast.style.opacity = "1";
    clearTimeout(toast._timer);
    toast._timer = setTimeout(() => { toast.style.opacity = "0"; }, 1800);
  }

  function applyActiveClass() {
    if (isPluginActive()) {
      document.documentElement.classList.add("asta-active");
      startObserver();
      sweep();
      maybeShowHardBlock();
      maybeShowStudyGate();
      if (isHomePath()) setupHomeScrollLock();
    } else {
      document.documentElement.classList.remove("asta-active");
      stopObserver();
      removeHardBlock();
      removeStudyGate();
      teardownHomeScrollLock();
      revealHidden();
    }
  }

  // ====== TRYB UCZENIA SIE: GATE 15 SEK ======

  function maybeShowStudyGate() {
    if (!isBlockingActive()) return;
    if (studyGateShownThisLoad) return;
    // Pokaz tylko gdy nie ma juz hard-blocka (reels/explore)
    if (document.getElementById("asta-ig-hardblock")) return;

    studyGateShownThisLoad = true;
    // Loguj wizyte
    try {
      chrome.runtime.sendMessage({ type: "STUDY_LOG_VISIT", site: "instagram" });
    } catch (_) {}

    const tryShow = () => {
      if (document.body) showStudyGate();
      else setTimeout(tryShow, 80);
    };
    tryShow();
  }

  function showStudyGate() {
    if (document.getElementById("asta-study-gate")) return;

    // Dwie grafiki motywacyjne — fullscreen, obok siebie.
    let img1Src = "", img2Src = "";
    try {
      img1Src = chrome.runtime.getURL("motywacja/732d0f772addab55f9832cdc1762aef9.jpg");
      img2Src = chrome.runtime.getURL("motywacja/877efa87aeb2006c49ac2391c16332cc.jpg");
    } catch (_) {}

    const overlay = document.createElement("div");
    overlay.id = "asta-study-gate";
    overlay.innerHTML = `
      <div class="asta-sg-stage">
        <div class="asta-sg-img-wrap" id="asta-sg-wrap-1">
          <div class="asta-sg-title-on-img">🎓 Ej pipo, miales sie uczyc!</div>
        </div>
        <div class="asta-sg-img-wrap" id="asta-sg-wrap-2"></div>
      </div>
    `;
    document.body.appendChild(overlay);

    // Wstrzykuje <img> przez JS (addEventListener zamiast inline onerror,
    // bo IG ma czesto restrykcyjne CSP blokujace inline handlery).
    const makeImg = (src, wrapId) => {
      if (!src) return;
      const wrap = document.getElementById(wrapId);
      if (!wrap) return;
      const img = document.createElement("img");
      img.src = src;
      img.addEventListener("error", () => { img.style.display = "none"; });
      img.addEventListener("load", () => {
        try { console.log("[Asta] Zaladowano:", src); } catch (_) {}
      });
      // Wstawiamy <img> jako pierwszy element, zeby tytul (juz w wrap) byl ponad nim
      wrap.insertBefore(img, wrap.firstChild);
    };
    makeImg(img1Src, "asta-sg-wrap-1");
    makeImg(img2Src, "asta-sg-wrap-2");
  }

  function removeStudyGate() {
    const el = document.getElementById("asta-study-gate");
    if (el) el.remove();
  }

  function loadStudyMode() {
    chrome.storage.local.get([STUDY_KEY, FEED_BLOCK_KEY, POMO_KEY], (res) => {
      const s = res[STUDY_KEY];
      studyActive = !!(s && s.active);
      feedBlockManual = !!res[FEED_BLOCK_KEY];
      pomoSnapshot = res[POMO_KEY] || null;
      if (isBlockingActive() && isPluginActive()) maybeShowStudyGate();
      scheduleBreakEndRecheck();
    });
  }

  // Reaguj na zmiany trybu nauki, manualnej blokady ORAZ fazy Pomodoro
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;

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
    if (!wasBlocking && nowBlocking) {
      // Wlaczyles blokowanie (lub skonczyla sie przerwa) — pokaz gate
      studyGateShownThisLoad = false;
      maybeShowStudyGate();
    }
    if (wasBlocking && !nowBlocking) {
      // Przerwa sie zaczela (lub wylaczyles tryb) — zdejmij gate, IG wolne
      removeStudyGate();
    }
  });

  loadStudyMode();

  // ====== TWARDY BLOK NA REELS / EXPLORE ======

  function maybeShowHardBlock() {
    if (!isPluginActive()) return;
    if (isReelsPath()) {
      showHardBlock("reels");
    } else if (isExplorePath()) {
      showHardBlock("explore");
    } else {
      removeHardBlock();
    }
  }

  function showHardBlock(reason) {
    if (document.getElementById("asta-ig-hardblock")) return;
    if (!document.body) {
      setTimeout(() => showHardBlock(reason), 80);
      return;
    }

    const overlay = document.createElement("div");
    overlay.id = "asta-ig-hardblock";
    const label = reason === "reels" ? "Reels" : "Explore";
    const msg = reason === "reels"
      ? "Reels to ta sama pulapka co YT Shortsy. Nie wchodzimy."
      : "Explore karmi Cie czyms co algorytm uzna za najbardziej uzalezniajace. Nie wchodzimy.";
    overlay.innerHTML = `
      <div class="asta-ig-hb-title">🚫 ${label} — STOP</div>
      <div class="asta-ig-hb-subtitle">${msg}</div>
      <div class="asta-ig-hb-buttons">
        <button id="asta-ig-hb-home">Wroc do strony glownej</button>
        <button id="asta-ig-hb-dm" class="asta-ig-hb-secondary">Otworz DM</button>
        <button id="asta-ig-hb-back" class="asta-ig-hb-secondary">Cofnij</button>
      </div>
    `;
    document.body.appendChild(overlay);

    document.getElementById("asta-ig-hb-home").addEventListener("click", () => {
      location.href = "https://www.instagram.com/";
    });
    document.getElementById("asta-ig-hb-dm").addEventListener("click", () => {
      location.href = "https://www.instagram.com/direct/inbox/";
    });
    document.getElementById("asta-ig-hb-back").addEventListener("click", () => {
      if (history.length > 1) history.back();
      else location.href = "https://www.instagram.com/";
    });
  }

  function removeHardBlock() {
    const el = document.getElementById("asta-ig-hardblock");
    if (el) el.remove();
  }

  // ====== HELPERY DOPASOWANIA TEKSTU ======

  // Tylko bezposredni tekst (bez zagniezdzonych elementow) — zeby nie laczyc
  // "Propozycje dla Ciebie" z postu z headerem w komentarzu itp.
  function directText(el) {
    if (!el) return "";
    let s = "";
    for (const node of el.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) s += node.textContent;
    }
    return s.trim();
  }

  function findFirstAncestor(el, predicate) {
    let n = el;
    let i = 0;
    while (n && i < 25) {
      if (predicate(n)) return n;
      n = n.parentElement;
      i++;
    }
    return null;
  }

  // ====== 1. KARUZELA STORIES ======
  // IG juz nie uzywa <ul> — to teraz <div> z buttonami. Wiec szukamy szerzej:
  // pierwszy element w <main> ktory:
  //   - jest PRZED jakimkolwiek <article> (czyli postem feedu)
  //   - zawiera >= 3 obrazki/canvas (avatary stories)
  //   - nie jest sam <main> ani <body>

  function hideStoriesCarousel(root) {
    const main = root.querySelector("main");
    if (!main) return;

    const tryHide = (el) => {
      if (!el) return false;
      if (el === main || el === document.body || el === document.documentElement) return false;
      if (el.dataset.astaHidden === "1") return false;
      // Jesli zawiera <article>, to jest to czesc feedu — NIE ruszamy
      if (el.querySelector("article")) return false;
      // Czy ma >= 3 obrazki / canvas?
      const visuals = el.querySelectorAll("img, canvas");
      if (visuals.length < 3) return false;
      // Czy uklad jest poziomy? Sprawdzamy bounding-rect pierwszych 3 obrazow
      try {
        const rects = [...visuals].slice(0, 3).map(v => v.getBoundingClientRect());
        const ys = rects.map(r => r.top);
        const maxY = Math.max(...ys);
        const minY = Math.min(...ys);
        if (maxY - minY > 80) return false; // nie sa w jednej linii
      } catch (_) { /* getBoundingClientRect mogl wybuchnac */ }

      el.style.display = "none";
      el.dataset.astaHidden = "1";
      return true;
    };

    // Probujemy direct children, potem grandchildren
    for (const child of main.children) {
      if (tryHide(child)) return;
    }
    for (const child of main.children) {
      if (!child.children) continue;
      for (const grand of child.children) {
        if (tryHide(grand)) return;
      }
    }
    // Ostatnia desperacka proba — pierwsza <section> w main
    const firstSection = main.querySelector("section");
    if (firstSection && tryHide(firstSection)) return;
  }

  // ====== 2. ZAKLADKI "DLA CIEBIE" / "OBSERWOWANI" ======

  const TAB_LABELS = ["Dla Ciebie", "Obserwowani", "For you", "Following"];

  function hideTabsBar(root) {
    // Tabs to zwykle role="tablist" lub kontener z roznymi role="tab" / role="link"
    // Idziemy prosto po tekscie
    const candidates = root.querySelectorAll("main span, main div");
    for (const el of candidates) {
      if (el.dataset.astaTabScan === "1") continue;
      el.dataset.astaTabScan = "1";
      const t = directText(el);
      if (TAB_LABELS.includes(t)) {
        // Znajdz wspolnego rodzica zakladek — taki ktory zawiera obie etykiety
        const bar = findFirstAncestor(el, n => {
          if (!n || n === document.body) return false;
          const txt = n.textContent || "";
          // rodzic ktory zawiera obie etykiety (lub PL+EN)
          return (txt.includes("Dla Ciebie") && txt.includes("Obserwowani")) ||
                 (txt.includes("For you") && txt.includes("Following"));
        });
        if (bar) {
          bar.style.display = "none";
          bar.dataset.astaHidden = "1";
        }
      }
    }
  }

  // ====== 3. POSTY "PROPOZYCJE DLA CIEBIE" ======

  const SUGGEST_LABELS = [
    "Propozycje dla Ciebie",
    "Sugerowane dla Ciebie",
    "Suggested for you",
    "Suggested posts",
    "Sugerowane posty"
  ];

  function hideSuggestedArticles(root) {
    const articles = root.querySelectorAll("article");
    for (const art of articles) {
      if (art.dataset.astaHidden === "1") continue;
      // Sprawdz tylko poczatek (header postu)
      const head = (art.textContent || "").slice(0, 250);
      if (SUGGEST_LABELS.some(l => head.includes(l))) {
        art.style.display = "none";
        art.dataset.astaHidden = "1";
      }
    }
  }

  // ====== 4. PRAWY PANEL "PROPOZYCJE DLA CIEBIE" ======

  function hideSidebarSuggestions(root) {
    // Szukamy elementu ze SCISLYM tekstem "Propozycje dla Ciebie" (lub odpowiednik)
    // i ukrywamy jego pojemnik (zwykle <aside> lub kilka div w gore)
    const candidates = root.querySelectorAll("aside span, aside div, span, div");
    for (const el of candidates) {
      if (el.dataset.astaSidebarScan === "1") continue;
      el.dataset.astaSidebarScan = "1";
      const t = directText(el);
      if (!t) continue;
      if (
        t === "Propozycje dla Ciebie" ||
        t === "Suggested for you" ||
        t === "Sugerowane dla Ciebie"
      ) {
        // Znajdz najwygodniejszy pojemnik: <aside> jesli istnieje, inaczej kilka poziomow w gore
        const aside = el.closest("aside");
        if (aside) {
          // Czesc IG ma jedno <aside> na cala kolumne, czesc na sekcje.
          // Sprawdzmy czy to nasza kolumna z follow-suggestions (zawiera "Obserwuj")
          const txt = aside.textContent || "";
          if (txt.includes("Obserwuj") || txt.includes("Follow")) {
            // Hide caly aside? Moze byc za szeroko (wycina rowniez profil uzytkownika u gory)
            // Lepiej ukryc tylko sekcje "Propozycje dla Ciebie"
            const sectionParent = findFirstAncestor(el, n =>
              n.tagName === "SECTION" ||
              (n.tagName === "DIV" && n.children && n.children.length >= 3 &&
               (n.textContent || "").includes("Obserwuj"))
            );
            if (sectionParent && sectionParent !== aside) {
              sectionParent.style.display = "none";
              sectionParent.dataset.astaHidden = "1";
              continue;
            }
          }
        }
        // Fallback: skoczmy 4-5 poziomow w gore
        let p = el;
        for (let i = 0; i < 5 && p.parentElement; i++) p = p.parentElement;
        if (p && p !== document.body) {
          p.style.display = "none";
          p.dataset.astaHidden = "1";
        }
      }
    }
  }

  // ====== SWEEP / OBSERVER ======

  function sweep() {
    if (!isPluginActive()) return;
    maybeShowHardBlock();
    // hideStoriesCarousel — wylaczone na prosbe usera, stories od obserwowanych
    // sa OK, to nie algorytmiczne smieci.
    try { hideTabsBar(document); } catch (_) {}
    try { hideSuggestedArticles(document); } catch (_) {}
    try { hideSidebarSuggestions(document); } catch (_) {}
  }

  // ====== NAWIGACJA SPA ======
  // IG to single-page-app — URL zmienia sie bez przeladowania strony.
  // Bez tego detekcja /reels/ nie zadziala po klikach wewnatrz IG.
  let lastUrl = location.href;
  setInterval(() => {
    if (location.href !== lastUrl) {
      lastUrl = location.href;
      removeHardBlock();
      maybeShowHardBlock();
      // Scroll lock tylko na home
      if (isHomePath() && isPluginActive()) {
        setupHomeScrollLock();
      } else {
        teardownHomeScrollLock();
      }
    }
  }, 400);

  function startObserver() {
    if (observer) return;
    observer = new MutationObserver(() => sweep());
    observer.observe(document.body || document.documentElement, {
      childList: true,
      subtree: true
    });
  }

  function stopObserver() {
    if (observer) {
      observer.disconnect();
      observer = null;
    }
  }

  function revealHidden() {
    document.querySelectorAll('[data-asta-hidden="1"]').forEach(el => {
      el.style.display = "";
      delete el.dataset.astaHidden;
    });
  }

  // ====== START + REAKCJA NA STORAGE ======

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
  });

  loadStateAndApply();

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => { sweep(); });
  } else {
    sweep();
  }
})();
