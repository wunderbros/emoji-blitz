(() => {
  "use strict";

  const ROUND_SIZE = 10;
  const ROUND_SECONDS = 30;
  const HISTORY_LIMIT = 20;
  const ANSWER_ALIASES = {
    kleiderkasten: ["Kleiderschrank"],
    feuerwehrauto: ["Feuerwehrwagen", "Feuerwehrauto"],
    krankenwagen: ["Rettungswagen", "Rettungsauto"],
    muellwagen: ["Müllauto"],
    hundehuette: ["Hundehaus"],
    taucherbrille: ["Tauchbrille"],
    zitronentorte: ["Zitronenkuchen"],
    nutellabrot: ["Schokobrot", "Schokoladenbrot"],
    teetasse: ["Teebecher"],
    fussballschuh: ["Fußballstiefel"],
    sonnenblumenkern: ["Sonnenblumensamen"]
  };
  const puzzles = Array.isArray(window.EMOJI_PUZZLES) ? window.EMOJI_PUZZLES : [];
  const screens = {
    start: document.querySelector("#startScreen"),
    game: document.querySelector("#gameScreen"),
    result: document.querySelector("#resultScreen")
  };
  const el = (selector) => document.querySelector(selector);

  function storageGet(key, fallback = "") {
    try { return localStorage.getItem(key) ?? fallback; }
    catch (_) { return fallback; }
  }

  function storageSet(key, value) {
    try { localStorage.setItem(key, value); }
    catch (_) { /* Das Spiel bleibt auch ohne Browserspeicher vollständig spielbar. */ }
  }

  let round = [];
  let results = [];
  let index = 0;
  let score = 0;
  let remainingMs = ROUND_SECONDS * 1000;
  let lastTickAt = 0;
  let timerId = null;
  let advanceTimerId = null;
  let focusTimerId = null;
  let questionSerial = 0;
  let locked = false;
  let hasTyped = false;
  let acceptingAnswersAt = 0;
  let gameHasFocus = document.hasFocus();
  let currentPlayer = "Gast";
  let currentHistoryId = "";
  let soundOn = storageGet("emojiBlitzSound", "on") !== "off";
  let audioContext = null;

  function showScreen(name) {
    Object.entries(screens).forEach(([key, node]) => node.classList.toggle("active", key === name));
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function shuffle(items) {
    const copy = [...items];
    for (let i = copy.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  function normalize(value) {
    return String(value)
      .trim()
      .toLocaleLowerCase("de-DE")
      .replace(/ß/g, "ss")
      .replace(/ä/g, "ae")
      .replace(/ö/g, "oe")
      .replace(/ü/g, "ue")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]/g, "");
  }

  function pointsForElapsed(ms) {
    if (ms <= 10000) return 20;
    if (ms <= 20000) return 15;
    return 10;
  }

  function editDistance(left, right) {
    const previous = Array.from({ length: right.length + 1 }, (_, index) => index);
    for (let i = 1; i <= left.length; i += 1) {
      let diagonal = previous[0];
      previous[0] = i;
      for (let j = 1; j <= right.length; j += 1) {
        const old = previous[j];
        previous[j] = Math.min(
          previous[j] + 1,
          previous[j - 1] + 1,
          diagonal + (left[i - 1] === right[j - 1] ? 0 : 1)
        );
        diagonal = old;
      }
    }
    return previous[right.length];
  }

  function answerMatches(guess, puzzle) {
    const normalizedGuess = normalize(guess);
    const normalizedExpected = normalize(puzzle.answer);
    const accepted = [
      puzzle.answer,
      ...(Array.isArray(puzzle.aliases) ? puzzle.aliases : []),
      ...(ANSWER_ALIASES[normalizedExpected] || [])
    ].map(normalize).filter(Boolean);
    return accepted.some((candidate) => {
      if (candidate === normalizedGuess) return true;
      const maxTypos = candidate.length >= 15 ? 3 : candidate.length >= 8 ? 2 : 1;
      return editDistance(normalizedGuess, candidate) <= maxTypos;
    });
  }

  function loadHistory() {
    try {
      const parsed = JSON.parse(storageGet("emojiBlitzHistory", "[]"));
      return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
      return [];
    }
  }

  function saveHistory(history) {
    storageSet("emojiBlitzHistory", JSON.stringify(history.slice(0, HISTORY_LIMIT)));
  }

  function renderHistory(history) {
    const body = el("#historyBody");
    body.textContent = "";
    history.slice(0, 10).forEach((entry) => {
      const row = document.createElement("tr");
      if (entry.id === currentHistoryId) row.classList.add("current");
      const playerCell = document.createElement("td");
      playerCell.textContent = entry.id === currentHistoryId ? `${entry.player} (aktuell)` : entry.player;
      const scoreCell = document.createElement("td");
      scoreCell.textContent = String(entry.score);
      const correctCell = document.createElement("td");
      correctCell.textContent = `${entry.correct}/10`;
      row.append(playerCell, scoreCell, correctCell);
      body.appendChild(row);
    });
  }

  function beep(kind) {
    if (!soundOn) return;
    try {
      audioContext ||= new (window.AudioContext || window.webkitAudioContext)();
      const now = audioContext.currentTime;
      const oscillator = audioContext.createOscillator();
      const gain = audioContext.createGain();
      oscillator.type = kind === "correct" ? "sine" : "triangle";
      oscillator.frequency.setValueAtTime(kind === "correct" ? 620 : 230, now);
      if (kind === "correct") oscillator.frequency.exponentialRampToValueAtTime(920, now + .16);
      else oscillator.frequency.exponentialRampToValueAtTime(150, now + .18);
      gain.gain.setValueAtTime(.0001, now);
      gain.gain.exponentialRampToValueAtTime(.11, now + .02);
      gain.gain.exponentialRampToValueAtTime(.0001, now + .24);
      oscillator.connect(gain).connect(audioContext.destination);
      oscillator.start(now);
      oscillator.stop(now + .25);
    } catch (_) {
      soundOn = false;
    }
  }

  function setupDots() {
    el("#roundDots").innerHTML = Array.from({ length: ROUND_SIZE }, (_, dotIndex) => `<span class="${dotIndex === 0 ? "current" : ""}"></span>`).join("");
  }

  function paintDots() {
    [...el("#roundDots").children].forEach((dot, dotIndex) => {
      dot.className = "";
      if (dotIndex < results.length) dot.classList.add(results[dotIndex].correct ? "correct" : "wrong");
      else if (dotIndex === index) dot.classList.add("current");
    });
  }

  function startGame() {
    if (puzzles.length < ROUND_SIZE) return;
    clearInterval(timerId);
    clearTimeout(advanceTimerId);
    round = shuffle(puzzles).slice(0, ROUND_SIZE);
    results = [];
    index = 0;
    score = 0;
    currentPlayer = el("#playerName").value.trim() || "Gast";
    el("#scoreLabel").textContent = "0";
    setupDots();
    showScreen("game");
    showPuzzle();
  }

  function showPuzzle() {
    locked = false;
    hasTyped = false;
    const puzzle = round[index];
    const oldForm = el("#answerForm");
    const freshForm = oldForm.cloneNode(true);
    oldForm.replaceWith(freshForm);
    questionSerial += 1;
    freshForm.dataset.questionSerial = String(questionSerial);
    const input = el("#answerInput");
    el("#roundLabel").textContent = `${index + 1} / ${ROUND_SIZE}`;
    el("#progressBar").style.width = `${((index + 1) / ROUND_SIZE) * 100}%`;
    el("#categoryLabel").textContent = `${puzzle.category} · ${puzzle.difficulty}`;
    el("#emojiDisplay").textContent = puzzle.emojis;
    el("#emojiDisplay").setAttribute("aria-label", `Emoji-Rätsel ${index + 1}`);
    el("#feedback").textContent = "";
    el("#feedback").className = "feedback";
    input.value = "";
    input.disabled = false;
    el("#answerForm button").disabled = false;
    paintDots();
    remainingMs = ROUND_SECONDS * 1000;
    lastTickAt = performance.now();
    acceptingAnswersAt = lastTickAt + 350;
    updateTimer();
    clearInterval(timerId);
    timerId = setInterval(updateTimer, 100);
    clearTimeout(focusTimerId);
    focusTimerId = setTimeout(() => input.focus(), 120);
  }

  function updateTimer() {
    const now = performance.now();
    if (document.hidden || !gameHasFocus) {
      lastTickAt = now;
      return;
    }
    remainingMs = Math.max(0, remainingMs - Math.max(0, now - lastTickAt));
    lastTickAt = now;
    const remaining = Math.ceil(remainingMs / 1000);
    const ratio = remainingMs / (ROUND_SECONDS * 1000);
    el("#timerLabel").textContent = String(remaining);
    el("#timerRing").style.strokeDashoffset = String(327 * (1 - ratio));
    el("#timerWrap").classList.toggle("warning", remaining <= 20 && remaining > 10);
    el("#timerWrap").classList.toggle("danger", remaining <= 10);
    if (remainingMs <= 0) finishQuestion(false, 0, "timeout");
  }

  function submitAnswer(event) {
    event.preventDefault();
    if (Number(event.target.dataset.questionSerial) !== questionSerial) return;
    if (locked) return;
    if (performance.now() < acceptingAnswersAt) return;
    const value = el("#answerInput").value;
    if (!hasTyped || !value.trim()) {
      el("#feedback").textContent = "Tippe zuerst eine Antwort ein 🙂";
      el("#answerInput").focus();
      return;
    }
    const elapsed = ROUND_SECONDS * 1000 - remainingMs;
    const correct = answerMatches(value, round[index]);
    finishQuestion(correct, correct ? pointsForElapsed(elapsed) : 0, correct ? "correct" : "wrong");
  }

  function finishQuestion(correct, points, reason) {
    if (locked) return;
    locked = true;
    clearInterval(timerId);
    el("#answerInput").disabled = true;
    el("#answerForm button").disabled = true;
    score += points;
    results.push({ correct, points, answer: round[index].answer });
    el("#scoreLabel").textContent = String(score);
    const feedback = el("#feedback");
    feedback.className = `feedback ${correct ? "correct" : "wrong"}`;
    if (correct) {
      feedback.textContent = `Richtig! +${points} Punkte 🎉`;
      beep("correct");
    } else if (reason === "timeout") {
      feedback.textContent = `Zeit vorbei! Lösung: ${round[index].answer}`;
      beep("wrong");
    } else {
      feedback.textContent = `Knapp daneben! Lösung: ${round[index].answer}`;
      beep("wrong");
    }
    paintDots();
    clearTimeout(advanceTimerId);
    advanceTimerId = setTimeout(nextQuestion, 1850);
  }

  function nextQuestion() {
    index += 1;
    if (index >= ROUND_SIZE) finishGame();
    else showPuzzle();
  }

  function finishGame() {
    clearInterval(timerId);
    clearTimeout(advanceTimerId);
    const correct = results.filter((result) => result.correct).length;
    const fast = results.filter((result) => result.points === 20).length;
    const history = loadHistory();
    const previousBest = Math.max(Number(storageGet("emojiBlitzBest", "0")), ...history.map((entry) => Number(entry.score) || 0));
    const best = Math.max(previousBest, score);
    storageSet("emojiBlitzBest", String(best));
    currentHistoryId = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const currentEntry = { id: currentHistoryId, player: currentPlayer, score, correct, fast, playedAt: new Date().toISOString() };
    const updatedHistory = [currentEntry, ...history].slice(0, HISTORY_LIMIT);
    saveHistory(updatedHistory);
    el("#finalScore").textContent = String(score);
    el("#correctCount").textContent = String(correct);
    el("#fastCount").textContent = String(fast);
    el("#bestScore").textContent = String(best);
    renderHistory(updatedHistory);
    const level = score >= 170 ? ["Emoji-Legende!", "👑"] : score >= 130 ? ["Emoji-Profi!", "🏆"] : score >= 80 ? ["Stark geraten!", "🌟"] : ["Guter Anfang!", "🚀"];
    el("#resultTitle").textContent = level[0];
    el("#resultIcon").textContent = level[1];
    el("#resultMessage").textContent = score === best && score > previousBest ? "Neuer persönlicher Rekord!" : "Schaffst du in der nächsten Runde noch mehr?";
    el("#sharePreview").textContent = shareText();
    el("#copyStatus").textContent = "";
    showScreen("result");
    const againButton = el("#againButton");
    againButton.disabled = true;
    el("#resultTitle").setAttribute("tabindex", "-1");
    el("#resultTitle").focus();
    setTimeout(() => { againButton.disabled = false; }, 900);
    if (score >= 130) burstConfetti();
  }

  function prepareNextRound() {
    clearInterval(timerId);
    clearTimeout(advanceTimerId);
    locked = true;
    showScreen("start");
    const nameInput = el("#playerName");
    setTimeout(() => {
      nameInput.focus();
      nameInput.select();
    }, 100);
  }

  function shareText() {
    const grid = results.map((result) => result.points === 20 ? "🟪" : result.points === 15 ? "🟦" : result.points === 10 ? "🟩" : "⬜").join("");
    const correct = results.filter((result) => result.correct).length;
    return `⚡ Emoji-Blitz · ${currentPlayer}\n${grid}\n${score}/200 Punkte · ${correct}/10 Wörter\nKannst du mich schlagen?`;
  }

  async function shareResult() {
    const text = shareText();
    try {
      if (navigator.share) {
        await navigator.share({ title: "Emoji-Blitz", text });
        el("#copyStatus").textContent = "Ergebnis geteilt!";
        return;
      }
      await navigator.clipboard.writeText(text);
      el("#copyStatus").textContent = "Ergebnis kopiert – jetzt an Freunde schicken!";
    } catch (_) {
      const textarea = document.createElement("textarea");
      textarea.value = text;
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand("copy");
      textarea.remove();
      el("#copyStatus").textContent = "Ergebnis kopiert – jetzt an Freunde schicken!";
    }
  }

  function burstConfetti() {
    const colors = ["#7657ff", "#ff5c9a", "#ffd43b", "#22b573", "#4cc9f0"];
    const box = el("#confetti");
    box.innerHTML = "";
    for (let i = 0; i < 55; i += 1) {
      const piece = document.createElement("i");
      piece.style.left = `${Math.random() * 100}%`;
      piece.style.background = colors[i % colors.length];
      piece.style.animationDelay = `${Math.random() * .55}s`;
      piece.style.setProperty("--drift", `${(Math.random() - .5) * 180}px`);
      box.appendChild(piece);
    }
    setTimeout(() => { box.innerHTML = ""; }, 3200);
  }

  function toggleSound() {
    soundOn = !soundOn;
    storageSet("emojiBlitzSound", soundOn ? "on" : "off");
    updateSoundButton();
    if (soundOn) beep("correct");
  }

  function updateSoundButton() {
    const button = el("#soundButton");
    button.textContent = soundOn ? "🔊" : "🔇";
    button.setAttribute("aria-pressed", String(soundOn));
    button.setAttribute("aria-label", soundOn ? "Töne ausschalten" : "Töne einschalten");
  }

  function setGameFocus(focused) {
    gameHasFocus = focused;
    lastTickAt = performance.now();
    const playing = screens.game.classList.contains("active") && !locked;
    el("#pauseNotice").hidden = !playing || focused;
    if (focused && playing) {
      clearTimeout(focusTimerId);
      focusTimerId = setTimeout(() => el("#answerInput").focus(), 80);
    }
  }

  function setupOfflineSupport() {
    if (!("serviceWorker" in navigator) || !/^https?:$/.test(location.protocol)) return;
    const offlineStatus = el("#offlineStatus");
    offlineStatus.textContent = "Offline wird vorbereitet …";
    navigator.serviceWorker.register("./sw.js", { scope: "./", updateViaCache: "none" })
      .then(async (registration) => {
        await navigator.serviceWorker.ready;
        offlineStatus.textContent = "Offline bereit ✓";
        registration.update().catch(() => undefined);
      })
      .catch(() => {
        offlineStatus.textContent = navigator.serviceWorker.controller
          ? "Offline bereit ✓"
          : "Offline-Speicherung nicht verfügbar";
      });
  }

  el("#puzzleCount").textContent = String(puzzles.length);
  el("#startButton").addEventListener("click", startGame);
  el("#againButton").addEventListener("click", prepareNextRound);
  el("#shareButton").addEventListener("click", shareResult);
  el("#soundButton").addEventListener("click", toggleSound);
  document.addEventListener("submit", (event) => {
    if (event.target.id === "answerForm") submitAnswer(event);
  });
  document.addEventListener("input", (event) => {
    if (event.target.id === "answerInput") hasTyped = event.target.value.trim().length > 0;
  });
  document.addEventListener("visibilitychange", () => {
    setGameFocus(!document.hidden && document.hasFocus());
  });
  window.addEventListener("blur", () => setGameFocus(false));
  window.addEventListener("focus", () => setGameFocus(true));
  updateSoundButton();
  setupOfflineSupport();
})();
