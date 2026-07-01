# Handoff: System rozwoju „Solo Leveling" — wtyczka „Asta Blokuje Shortsy"

> **Dla Claude Code:** przeczytaj ten plik w całości, potem `progress.js`, a potem
> pliki `ref-*.html/.jsx` jako referencje wizualne. Wtedy masz pełen obraz: CO budujemy,
> DLACZEGO (reguły) i KTÓRE pliki wtyczki podłączyć. Implementuj w istniejącym
> środowisku wtyczki (vanilla JS + Manifest V3), trzymając się jej wzorców.

---

## 1. Overview
Rozszerzamy istniejącą wtyczkę Chrome (MV3) blokującą Shorts/feedy o **system rozwoju w stylu Solo Leveling**:
czas skupionej nauki (który wtyczka **już** mierzy) zamienia się w **poziomy przedmiotów**, **kasę** (motywacja),
**streak**, **kalendarz** i **questy**. Cel: mentalnie nagradzać naukę i kierować uwagę.

## 2. About the design files
Pliki `ref-*.html` / `ref-*.jsx` to **referencje wizualne stworzone w HTML/React** — pokazują docelowy wygląd
i zachowanie, **nie są kodem produkcyjnym do skopiowania 1:1**. Zadanie: **odtworzyć te ekrany w środowisku
wtyczki** (czyste HTML/CSS/JS + `chrome.storage` + message passing do `background.js`), korzystając z jej
istniejących wzorców. Plik `progress.js` jest **wyjątkiem** — to gotowy, czysty moduł logiki do wrzucenia wprost.

## 3. Fidelity
- **Hi-fi (odtwórz pixel-perfect):** `ref-System (hi-fi).html` (+ `ref-system.jsx`, `ref-quests.jsx`),
  `ref-Popup.html`, `ref-Pomodoro.html`.
- Wireframe'y (5 podejść) były tylko etapem eksploracji — **nie** są częścią tego wdrożenia.

---

## 4. Model danych — co JUŻ jest (nie ruszać struktury, tylko rozszerzyć)
Wszystko w `chrome.storage.local`. Z `background.js` / `journal.js`:

```js
astaStudy = {
  active: bool,
  sessionStart: number|null,
  log: [{ site:"instagram"|"facebook", at:ts }],   // rozproszenia
  history: [{ start:ts, end:ts, log:[...] }],       // ZAKOŃCZONE sesje  ← źródło GODZIN
  lastExportAt: number|null
}
astaState = { enabled, disabledUntil }
astaStats = { dateKey, today:{watched,blocked}, total:{...} }
astaFocusMode = bool
astaStudyTabs = [url,url,url]
```

**Kluczowa obserwacja:** `astaStudy.history[i]` ma `start` i `end` → **czas nauki już istnieje**.
Z tego liczymy poziomy/kasę/streak/kalendarz. Nie trzeba dokładać mierzenia czasu.

## 5. Model danych — co DODAĆ
1. **Przedmiot(y) przy sesji.** Do obiektu sesji w `history` dopisać `subjects: string[]`.
   Źródło: picker z ekranu sesji (Pomodoro) → zapis do `astaSessionPick`, a `background.js`
   wpina go przy zamknięciu sesji.
2. **Cykle rytmu.** Do sesji dopisać `cycles: number` (liczba ukończonych cykli 45/10) — potrzebne do bonusu.
   Źródło: timer Pomodoro liczy cykle i przekazuje przy końcu sesji.
3. **Nowy klucz `astaQuests`:**
   ```js
   astaQuests = [{ id, text, subject?, reward:number, done:bool, createdAt }]
   ```
4. **Nowy klucz `astaSessionPick`:** `string[]` — ostatnio wybrane przedmioty (picker).
5. **(Opcjonalnie) `astaSubjects`:** lista nazw przedmiotów do pickera (jeśli ma być edytowalna w ustawieniach).

---

## 6. REGUŁY (to jest sedno — wszystkie siedzą w `progress.js` → `CONFIG`)
| Reguła | Wartość | Gdzie |
|---|---|---|
| Stawka | **28 zł / godzinę** nauki | `ZL_PER_HOUR` |
| Poziom | **75 min = LVL 1**, krzywa **rosnąca** (każdy kolejny +50% bazy) | `MIN_PER_LEVEL_1`, `LEVEL_GROWTH` |
| Decay | po **5 dniach** bez nauki przedmiot „rdzewieje": pasek się cofa, **ale LVL = podłoga** (nie spada poniżej pełnego poziomu) | `DECAY_AFTER_DAYS`, `DECAY_PCT_PER_DAY` |
| Dzień zaliczony | **≥ 120 min (2h)** → streak + podświetlony w kalendarzu | `DAY_GOAL_MIN` |
| Bonus za rytm | **1. cykl 45/10 = +20%**, **2. i kolejne = +30% (maks)**; **3h ciągiem bez przerw = 0 bonusu** | `BONUS_CYCLE_1/_N`, liczone z `session.cycles` |
| Kilka przedmiotów w sesji | **czas dzielony PO RÓWNO** między wybrane | `SPLIT_EQUAL` |
| Tolerancja odczytu | rytm liczony z cykli zaliczonych w Pomodoro (≈ ±10 min na blok) | timer |

`Progress.compute(astaStudy)` zwraca gotowca:
```js
{ subjects:[{name,lvl,pct,hours,minToNext,idleDays,rust}], totalHours, playerLevel,
  cash:{base,bonus,total}, streak, calendar:[{day,minutes,done}], best:{name,lvl,hours} }
```

### Decyzje przyjęte (zmień, jeśli chcesz inaczej)
1. **Przedmioty:** wybierane **przy starcie sesji** (picker-chipy z Pomodoro). Lista może być edytowalna w ustawieniach (`astaSubjects`).
2. **Kilka przedmiotów** → **split po równo** (np. 45 min na 2 przedmioty = po 22,5 min każdemu). Nie zawyża sum.
3. **Bonus:** dokładnie wg tabeli wyżej.

---

## 7. Ekrany do odtworzenia

### 7a. System — „Okno statusu" (NOWA strona `system.html` + `system.js`)
Referencja: `ref-System (hi-fi).html`, logika UI: `ref-system.jsx`, questy: `ref-quests.jsx`.
- **Nagłówek:** „SYSTEM ● ONLINE", panel „Okno statusu" + duży POZIOM gracza (`playerLevel`).
- **Karta postaci (radar):** sześciokąt top-6 przedmiotów wg poziomu (SVG). Obok 3 holo-staty: `totalHours`, `streak`, `best`.
- **Dzienne zadania (questy):** patrz `ref-quests.jsx` — pasek „TERAZ" (pierwszy nieukończony quest + nagroda),
  pasek postępu `X/Y` + suma kasy, lista z odhaczaniem (✓ przekreśla, dolicza kasę), dodawanie (tekst + nagroda zł), usuwanie.
  **Podłączyć pod `astaQuests`** (zamiast localStorage z mocka).
- **Lista przedmiotów:** karty z rangą E→S, paskiem XP, statusem AKTYWNY/ZANIEDBANY (z `rust`), sort: poziom/godziny/zaniedbane.
  **Dane z `Progress.compute().subjects`** (zamiast tablicy `SUBJECTS` w mocku).
- **Tweaki** (kolor energii / poświata / skan-linie) — w realnej wtyczce można pominąć lub zostawić jako ustawienia.

### 7b. Popup (`popup.html` / `popup.js` — MODYFIKACJA istniejącego)
Referencja: `ref-Popup.html`. Zmiany względem obecnego popupu:
- **Pierwszy licznik → radar-portal.** Mini-radar (SVG) + badge `LVL {playerLevel}`; klik = `chrome.tabs.create({url: chrome.runtime.getURL("system.html")})`.
- **Streak + mini-kalendarz** miesiąca (dni `done` z `Progress.compute()` podświetlone, dziś z obwódką).
- **System nagród:** karty „Zarobione" (`cash.base`), „Bonus za rytm" (`cash.bonus`), pasek „Razem" (`cash.total`).
- **Usunięte:** licznik „obejrzane dziś", przycisk „Wyzeruj statystyki", przycisk „Wyłącz na sztywno", **główny przełącznik włącz/wyłącz wtyczkę** (zostaje tylko „Wyłącz tymczasowo" z timerem).
- Prawą kartę streaka rozbito na 2 prostokąty: streak + szybki włącznik trybu nauki.

### 7c. Pomodoro / ekran sesji (`ref-Pomodoro.html`)
- **Picker przedmiotów** (chipy, multi-select) → zapis do `astaSessionPick`.
- Timer 45/10: alarm „45 min minęło", przerwa 10:00, **sygnał wizualny po 8 min** (ostatnie 2 min: bursztynowy puls).
- **Liczy cykle** → przy końcu sesji przekazać `cycles` do `background.js`, by trafiły do `history[i].cycles`.

---

## 8. Plan plik-po-pliku (integracja w repo wtyczki)
1. **`progress.js`** — wrzuć do katalogu wtyczki. Załaduj: `importScripts("progress.js")` w `background.js`,
   `<script src="progress.js">` w `popup.html` i `system.html`.
2. **`background.js`** — w `STUDY_TOGGLE` (i `STUDY_START_FROM_PROMPT`) przy starcie sesji odczytaj `astaSessionPick`
   i zapamiętaj; przy końcu sesji dopisz do `finishedSession`: `subjects` i `cycles`. Dodaj handlery wiadomości:
   `QUESTS_GET`, `QUESTS_SET`, `SESSION_PICK_SET`, `PROGRESS_GET` (zwraca `Progress.compute(study)`).
   ```js
   // przy końcu sesji (STUDY_TOGGLE → gałąź wyłączania):
   const pick = (await chrome.storage.local.get("astaSessionPick")).astaSessionPick || [];
   const finishedSession = { start: s.sessionStart, end: Date.now(), log: s.log.slice(),
                             subjects: pick, cycles: msg.cycles || 0 };
   ```
3. **`system.html` + `system.js`** — nowa strona (port `ref-system.jsx` + `ref-quests.jsx` na vanilla JS lub zostaw React/Babel,
   jeśli wygodniej). Dane: `chrome.runtime.sendMessage({type:"PROGRESS_GET"})` i `QUESTS_GET/SET`.
4. **`popup.html` + `popup.js`** — wprowadź zmiany z §7b. Radar i kalendarz rysuj z danych `PROGRESS_GET`.
5. **`manifest.json`** — dodaj `system.html` do `web_accessible_resources` (i ewentualnie ekran sesji).
   Strona otwierana przez `chrome.runtime.getURL`, więc nie wymaga nowych permission.
6. **Pomodoro** — jeśli ma być osobnym oknem: zarejestruj jak `startup-prompt.html` (lub wbuduj w `system.html`).

## 9. Czego nie da się zautomatyzować
- **HabitNow nie ma publicznego API** → questy przepisujemy ręcznie (pole + „wklej wiele linii" jako miły dodatek).
  Samo przepisywanie celu jest częścią metody, więc to OK.

## 10. Design tokens
**System / Pomodoro (ciemny sci-fi):** tło `#04060d`/`#0a1322`, energia `#3fc6ff` (cyan, opcje: `#7c5cff`,`#34e29b`,`#ffb13f`),
kasa/rangi `#ffc24d`, dobrze `#46e6a0`, ostrzeżenie `#ffb13f`, źle `#ff5a6e`, linie `#1d3a5c`.
Fonty: **Orbitron** (liczby/etykiety), **Chakra Petch** (nagłówki), **Rajdhani** (tekst).
Rangi wg poziomu: S `#ff7ad0`, A `#ffc24d`, B `#3fc6ff`, C `#46e6a0`, D `#9aa7bd`, E `#6b7891`.
**Popup (motyw Asty):** tło `#0f0f0f`, akcent czerwony `#ff4d4d`; postęp/portal w błękicie `#3fc6ff`; kasa w złocie `#ffc24d`.

## 11. Pliki w pakiecie
- `progress.js` — **gotowy** moduł logiki (drop-in).
- `ref-System (hi-fi).html`, `ref-system.jsx`, `ref-quests.jsx` — strona Systemu (UI).
- `ref-Popup.html` — przerobiony popup.
- `ref-Pomodoro.html` — ekran sesji z pickerem i przypominaczem przerw.
