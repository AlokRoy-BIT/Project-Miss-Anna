# Interactive Video — Class with Ms. Anna

A lesson video that plays in the browser and **pauses at set points to wait for a spoken
reply**. When the video reaches a pause point it stops, opens the microphone, listens for
the student to answer, checks the answer, and resumes. A wrong answer triggers **one**
remediation attempt: an assistant ("Foxy") slides in, re-asks the question with lip-synced
audio, listens once more, and then continues regardless.

Self-contained and dependency-free (Node's built-ins only) — no `npm install` needed.

## Quick start

```bash
cp .env.example .env        # then paste your OPENAI_API_KEY into .env
npm start                   # → http://localhost:4000
```

Open **http://localhost:4000** in Chrome or Safari, click **▶ Start**, and allow the
microphone. Ms. Anna teaches a need-vs-want lesson; when she asks *"What should she
choose?"* the video pauses and waits for the child to answer ("Fix the window!"). When
they finish speaking, it resumes.

> Requires a mic and a secure context — `localhost` is fine; any real deployment needs HTTPS.

## Project layout

```
interactive-video/
├─ server.js              # static server (HTTP range) + POST /transcribe (OpenAI STT)
├─ package.json           # "npm start" → node server.js  (no dependencies)
├─ .env.example           # copy to .env and add OPENAI_API_KEY
└─ public/
   ├─ index.html          # the stage: <video> + overlays
   ├─ styles.css          # all styling / animations
   ├─ app.js              # playback + pause-point state machine (lesson-agnostic)
   ├─ pausepoints.json    # ← the lesson config (edit this to change the interaction)
   └─ assets/
      ├─ Anna-final.mp4               # the lesson video
      ├─ foxy/{closed,slight,open}.png  # Foxy mouth poses for lip-sync
      └─ remediation/
         ├─ needwant.mp3              # Foxy's retry line
         └─ needwant.visemes.json     # its precomputed lip-sync timeline
```

## How it works

At each pause point the app **records** the student (mic + voice-activity detection to know
when they finish) → **transcribes** it (OpenAI STT, server-side) → **checks** the reply
against the expected answer.

- ✅ Match → the video resumes.
- ❌ No match → Foxy re-asks once (remediation audio), listens again, then resumes.

`server.js` forwards the recorded audio to OpenAI (`gpt-4o-mini-transcribe`); the
`OPENAI_API_KEY` is read from `.env` / the environment and never sent to the browser.
Matching is lenient (substring + fuzzy keyword/typo tolerance) so near-misses still pass.

## Editing the lesson (`public/pausepoints.json`)

Everything lesson-specific lives here — `app.js` stays generic.

```json
{
  "id": "needwant",                         // unique id
  "time": 37.6,                             // seconds into the video to pause
  "prompt": "Your turn! ...",               // (reference text for the interaction)
  "expect": ["fix window", "window", "fix"],// accepted phrases (case/punctuation-insensitive)
  "keywords": ["window", "fix", "repair"],  // extra fuzzy-match hints (optional; else derived from `expect`)
  "remediationPrompt": "Think again! ...",  // text shown in Foxy's bubble on a wrong answer
  "remediationAudio": "assets/remediation/needwant.mp3", // Foxy's spoken retry (optional)
  "maxRemediation": 1,                      // how many times Foxy re-asks before moving on
  "minSpeakMs": 300,                        // ignore blips shorter than this
  "silenceMs": 1000,                        // resume after this much silence once they've spoken
  "maxListenMs": 9000                       // if totally silent, give up and treat as no reply
}
```

Add more objects for additional pause points (they trigger in order).

**Swapping the lesson video:** drop your file in `public/assets/`, point `<video src>` in
`index.html` at it, and set each pause `time`. To change Foxy's retry voice, replace the
`remediationAudio` mp3 **and** regenerate its `.visemes.json` lip-sync timeline.

## Tuning

- **VAD / turn-taking** — per pause point in `pausepoints.json` (`silenceMs`, `minSpeakMs`,
  `maxListenMs`). Raise `silenceMs` if it cuts kids off too soon.
- **Mic sensitivity** — `SPEAK_THRESH` / `SILENCE_THRESH` at the top of `app.js`.
- **STT model** — `STT_MODEL` env var (default `gpt-4o-mini-transcribe`).

## Privacy

This streams a child's voice to OpenAI for transcription. Add a consent / no-storage
policy and serve over HTTPS before any non-local deployment.
