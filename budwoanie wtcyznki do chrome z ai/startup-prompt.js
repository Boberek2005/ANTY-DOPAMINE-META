/*
  startup-prompt.js — logika popupu "Uczymy sie?" pokazywanego przy starcie Brave.

  Trzy zachowania:
   - "Tak, lecimy" -> wysyla STUDY_START_FROM_PROMPT do background -> window.close()
   - "Nie, dzieki" -> window.close()
   - 5 minut bez reakcji -> window.close()
*/

const countdownEl = document.getElementById("countdown-num");
const yesBtn = document.getElementById("yes-btn");
const noBtn = document.getElementById("no-btn");

let secondsLeft = 300; // 5 minut

function fmtMMSS(total) {
  if (total < 0) total = 0;
  const m = Math.floor(total / 60);
  const s = total % 60;
  return m + ":" + String(s).padStart(2, "0");
}

const tick = setInterval(() => {
  secondsLeft--;
  if (countdownEl) countdownEl.textContent = fmtMMSS(secondsLeft);
  if (secondsLeft <= 0) {
    clearInterval(tick);
    try { window.close(); } catch (_) {}
  }
}, 1000);

yesBtn.addEventListener("click", () => {
  clearInterval(tick);
  yesBtn.disabled = true;
  yesBtn.textContent = "...";
  try {
    chrome.runtime.sendMessage({ type: "STUDY_START_FROM_PROMPT" }, () => {
      setTimeout(() => { try { window.close(); } catch (_) {} }, 300);
    });
  } catch (_) {
    try { window.close(); } catch (_) {}
  }
});

noBtn.addEventListener("click", () => {
  clearInterval(tick);
  try { window.close(); } catch (_) {}
});
