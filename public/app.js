// Interactive video with spoken-reply checking + one remediation attempt.
// Flow at a pause point:
//   listen (record + VAD) -> transcribe -> if reply matches the expected answer, resume;
//   else Foxy slides in and re-asks (remediation) -> listen again -> resume regardless.
//
// This file is lesson-agnostic: everything specific to a lesson (pause times,
// expected answers, fuzzy keywords, remediation audio) lives in pausepoints.json.

const video = document.getElementById("video");
const startOverlay = document.getElementById("startOverlay");
const startBtn = document.getElementById("startBtn");
const listenOverlay = document.getElementById("listenOverlay"); // holds the mic icon + "Speak"

// ---- Foxy (assistant sprite that slides in for remediation) ----
const foxy = document.getElementById("foxy");
const foxyBack = document.getElementById("foxyBack");
const foxyFront = document.getElementById("foxyFront");
const foxyBubble = document.getElementById("foxyBubble");
const foxyBubbleText = document.getElementById("foxyBubbleText");
const FPOSE = (n) => `assets/foxy/${n}.png`;
const F_REST = "closed";
const F_MOUTHS = { closed: "closed", slight: "slight", open: "open" };
Object.values(F_MOUTHS).forEach((n) => { const i = new Image(); i.src = FPOSE(n); });
const FOXY_SLIDE_MS = 520;
let foxyAnimating = false;
let foxyCues = [];        // precomputed viseme timeline for the current remediation audio
let foxyAudioEl = null;   // the playing remediation audio (drives mouth timing)
let fShown = F_REST, fIncoming = F_REST, fBlend = 1, fLastT = 0, fLastSwap = 0, fTarget = F_REST;

// ---- Pause points ----
let pausePoints = [];
const handled = new Set();
fetch("pausepoints.json")
  .then((r) => r.json())
  .then((pts) => { pausePoints = pts.sort((a, b) => a.time - b.time); })
  .catch(() => { pausePoints = []; });

// ---- Audio / VAD / recording ----
let micStream = null, audioCtx = null, analyser = null, timeData = null;
let activePoint = null;
let attempts = 0;         // remediation attempts used for the active point
let mode = "play";        // play | listen | busy  (busy = transcribing or Foxy speaking)
let turnId = 0;           // guards async callbacks against new turns

// VAD state
let hasSpoken = false, speakStart = 0, silenceStart = 0, listenStartT = 0;
const SPEAK_THRESH = 0.022;
const SILENCE_THRESH = 0.020;

// Recorder
let recorder = null, recChunks = [];

function readRms() {
  if (!analyser) return 0;
  analyser.getByteTimeDomainData(timeData);
  let s = 0;
  for (let i = 0; i < timeData.length; i++) { const d = (timeData[i] - 128) / 128; s += d * d; }
  return Math.sqrt(s / timeData.length);
}

function pickMime() {
  const opts = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg"];
  for (const o of opts) if (window.MediaRecorder && MediaRecorder.isTypeSupported(o)) return o;
  return "";
}

function normalize(s) {
  return (s || "").toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
}
function lev(a, b) {
  const m = a.length, n = b.length;
  const d = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n).fill(0)]);
  for (let j = 0; j <= n; j++) d[0][j] = j;
  for (let i = 1; i <= m; i++)
    for (let j = 1; j <= n; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[m][n];
}
// Lenient match: substring against `expect`, OR any spoken word close (typo/mishear)
// to a keyword. Keywords come from the pause point (`keywords`), or are derived from
// the `expect` phrases so no lesson-specific words are baked into this file.
function matches(text, pt) {
  const t = normalize(text);
  if (!t) return false;
  const phrases = (pt.expect || []).map(normalize);
  if (phrases.some((p) => p && t.includes(p))) return true;

  const keywords = (pt.keywords && pt.keywords.length ? pt.keywords : [])
    .map(normalize)
    .concat([...new Set(phrases.flatMap((p) => p.split(" ")))].filter((w) => w.length >= 3));
  const words = t.split(" ").filter(Boolean);
  for (const w of words) {
    for (const k of keywords) {
      if (!k) continue;
      if (w === k || (w.length >= 4 && (w.includes(k) || k.includes(w)))) return true;
      if (Math.abs(w.length - k.length) <= 2 && lev(w, k) <= 2) return true;
    }
  }
  return false;
}

// ---- Foxy lip-sync: precomputed phoneme (viseme) timeline synced to the audio ----
function fSetLayer(img, pose) {
  if (img.getAttribute("data-pose") !== pose) { img.src = FPOSE(pose); img.setAttribute("data-pose", pose); }
}
function resetFoxyMouth() {
  fShown = fIncoming = fTarget = F_REST; fBlend = 1;
  fSetLayer(foxyBack, F_REST); fSetLayer(foxyFront, F_REST); foxyFront.style.opacity = 0;
}
function foxyPoseAt(t) {
  const cues = foxyCues;
  for (let i = 0; i < cues.length; i++) {
    if (t >= cues[i].start && t < cues[i].end) return cues[i].pose;
  }
  return F_REST;
}
function startFoxyLipSync(audioEl, cues) {
  foxyAudioEl = audioEl;
  foxyCues = Array.isArray(cues) ? cues : [];
  fLastT = performance.now();
  foxyAnimating = true;
}
function stopFoxyLipSync() { foxyAnimating = false; foxyAudioEl = null; foxyCues = []; resetFoxyMouth(); }
function updateFoxyMouth() {
  const now = performance.now();
  const dt = now - fLastT; fLastT = now;
  const t = foxyAudioEl ? foxyAudioEl.currentTime : 0;
  const target = foxyPoseAt(t);
  if (target !== fIncoming) {
    fShown = fBlend >= 1 ? fIncoming : fShown;
    fIncoming = target; fBlend = 0;
    fSetLayer(foxyBack, fShown); fSetLayer(foxyFront, fIncoming);
  }
  if (fBlend < 1) {
    fBlend = Math.min(1, fBlend + dt / 60); // quick, smooth crossfade to keep in sync
    foxyFront.style.opacity = fBlend * fBlend * (3 - 2 * fBlend);
    if (fBlend >= 1) { fShown = fIncoming; fSetLayer(foxyBack, fShown); foxyFront.style.opacity = 0; }
  }
}

// ---- Start ----
startBtn.addEventListener("click", async () => {
  try {
    micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (e) {
    alert("Microphone permission is needed for the class to work.");
    return;
  }
  audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  const src = audioCtx.createMediaStreamSource(micStream);
  analyser = audioCtx.createAnalyser();
  analyser.fftSize = 1024;
  timeData = new Uint8Array(analyser.fftSize);
  src.connect(analyser);
  audioCtx.resume();

  startOverlay.classList.add("hidden");
  try { await video.play(); } catch (e) {}
  requestAnimationFrame(loop);
});

// ---- Main loop ----
function loop() {
  if (mode === "play" && !video.paused && !video.ended) {
    const t = video.currentTime;
    for (const pt of pausePoints) {
      if (!handled.has(pt.id) && t >= pt.time) { enterPause(pt); break; }
    }
  }
  if (mode === "listen") runVad();
  if (foxyAnimating) updateFoxyMouth();
  requestAnimationFrame(loop);
}

function enterPause(pt) {
  activePoint = pt;
  handled.add(pt.id);
  attempts = 0;
  video.pause();
  startListen(pt, false);
}

// ---- Listening (record + VAD) ----
function startListen(pt, isRemediation) {
  const my = ++turnId;
  mode = "listen";
  hasSpoken = false;
  speakStart = 0;
  silenceStart = 0;
  listenStartT = performance.now();
  listenOverlay.classList.remove("hidden"); // show the mic

  recChunks = [];
  try {
    const mime = pickMime();
    recorder = new MediaRecorder(micStream, mime ? { mimeType: mime } : undefined);
    recorder.ondataavailable = (e) => { if (e.data && e.data.size) recChunks.push(e.data); };
    recorder.onstop = () => onRecStop(my);
    recorder.start(200); // timeslice -> reliable chunks
  } catch (e) {
    recorder = null;
  }
}

function runVad() {
  const level = readRms();
  const now = performance.now();
  const minSpeakMs = activePoint.minSpeakMs ?? 300;
  const silenceMs = activePoint.silenceMs ?? 900;
  const maxListenMs = activePoint.maxListenMs ?? 7000;

  if (level > SPEAK_THRESH) {
    if (!hasSpoken) { hasSpoken = true; speakStart = now; }
    silenceStart = 0;
  } else if (hasSpoken && level < SILENCE_THRESH) {
    if (!silenceStart) silenceStart = now;
    else if (now - silenceStart > silenceMs && now - speakStart > minSpeakMs) { endListen(); return; }
  }
  // No speech at all within the window -> treat as empty reply.
  if (!hasSpoken && now - listenStartT > maxListenMs) endListen();
}

function endListen() {
  if (mode !== "listen") return;
  mode = "busy";
  if (recorder && recorder.state === "recording") recorder.stop(); // -> onRecStop
  else onRecStop(turnId);
}

async function onRecStop(my) {
  if (my !== turnId) return; // superseded (new turn)
  let text = "";
  const blob = recChunks.length ? new Blob(recChunks, { type: recChunks[0].type || "audio/webm" }) : null;
  try {
    if (blob && blob.size > 0) {
      const r = await fetch("/api/transcribe", {
        method: "POST",
        headers: { "Content-Type": blob.type || "audio/webm" },
        body: blob,
      });
      const data = await r.json();
      text = data.text || "";
    }
  } catch (e) { text = ""; }
  if (my !== turnId) return;
  handleResult(text);
}

function handleResult(text) {
  const pt = activePoint;
  if (!pt) return;
  if (matches(text, pt)) {
    resume();
    return;
  }
  const maxRem = pt.maxRemediation ?? 1;
  if (attempts < maxRem) {
    attempts++;
    remediate(pt);
  } else {
    resume(); // resume regardless after the allowed remediation
  }
}

// ---- Remediation: Foxy slides in from the left, re-asks (lip-synced),
//      then we listen once more with Foxy on screen. ----
function remediate(pt) {
  const my = ++turnId;
  mode = "busy";
  listenOverlay.classList.add("hidden"); // hide mic while Foxy slides in
  resetFoxyMouth();
  foxyBubbleText.textContent = pt.remediationPrompt || "Let's try again!";
  foxy.classList.add("in"); // slide Foxy in

  const speak = async () => {
    if (my !== turnId) return;
    foxyBubble.classList.add("show"); // pop the instruction bubble as he starts
    const proceed = () => { if (my === turnId) { stopFoxyLipSync(); startListen(pt, true); } };
    if (pt.remediationAudio) {
      // Load the precomputed viseme timeline (same base name, .visemes.json).
      let cues = [];
      try {
        const visUrl = pt.remediationAudio.replace(/\.mp3$/i, ".visemes.json");
        const v = await fetch(visUrl).then((r) => (r.ok ? r.json() : null));
        if (v && Array.isArray(v.cues)) cues = v.cues;
      } catch (e) {}
      if (my !== turnId) return;
      const a = new Audio(pt.remediationAudio);
      startFoxyLipSync(a, cues);
      a.onended = proceed;
      a.onerror = proceed;
      a.play().catch(proceed);
    } else {
      setTimeout(proceed, 400);
    }
  };
  // Let Foxy finish sliding in before he starts talking.
  setTimeout(speak, FOXY_SLIDE_MS);
}

// ---- Resume the main video (slide Foxy out first if he's on screen) ----
function resume() {
  turnId++; // invalidate any pending async
  mode = "play";
  activePoint = null;
  if (recorder && recorder.state === "recording") { try { recorder.stop(); } catch {} }
  stopFoxyLipSync();
  listenOverlay.classList.add("hidden");
  foxyBubble.classList.remove("show"); // pop the bubble out

  const foxyWasIn = foxy.classList.contains("in");
  foxy.classList.remove("in"); // slide Foxy back out
  if (foxyWasIn) setTimeout(() => video.play().catch(() => {}), FOXY_SLIDE_MS);
  else video.play().catch(() => {});
}
