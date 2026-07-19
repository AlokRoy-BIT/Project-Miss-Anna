// Dependency-free static server for the interactive video app.
// - Serves ./public with HTTP range support so <video> streams/seeks reliably.
// - POST /transcribe forwards recorded audio to OpenAI speech-to-text.
//   The OPENAI_API_KEY stays on the server and never reaches the browser.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "public");
const PORT = process.env.PORT || 4000;
const STT_MODEL = process.env.STT_MODEL || "gpt-4o-mini-transcribe";

// Read OPENAI_API_KEY from the environment, or a .env file (this folder, then parent).
// No dotenv dependency — we only need this one key.
function loadEnvKey() {
  for (const p of [path.join(__dirname, ".env"), path.join(__dirname, "..", ".env")]) {
    try {
      const m = fs.readFileSync(p, "utf8").match(/^OPENAI_API_KEY\s*=\s*"?([^"\n\r]+)"?/m);
      if (m) return m[1].trim();
    } catch { /* file not present — try the next candidate */ }
  }
  return null;
}
const OPENAI_API_KEY = process.env.OPENAI_API_KEY || loadEnvKey();

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".mp4": "video/mp4",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".mp3": "audio/mpeg",
};

const server = http.createServer((req, res) => {
  let urlPath = decodeURIComponent(req.url.split("?")[0]);

  // Speech-to-text: browser POSTs recorded audio bytes; we forward to OpenAI.
  // Same path as the Vercel serverless function (api/transcribe.js) so the client
  // code is identical in local dev and production.
  if (req.method === "POST" && (urlPath === "/api/transcribe" || urlPath === "/transcribe")) {
    handleTranscribe(req, res);
    return;
  }

  if (urlPath === "/") urlPath = "/index.html";
  // Prevent path traversal.
  const filePath = path.join(ROOT, path.normalize(urlPath));
  if (!filePath.startsWith(ROOT)) {
    res.writeHead(403).end("Forbidden");
    return;
  }
  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404).end("Not found");
      return;
    }
    const type = TYPES[path.extname(filePath)] || "application/octet-stream";
    const range = req.headers.range;
    if (range && type === "video/mp4") {
      const m = /bytes=(\d*)-(\d*)/.exec(range);
      const start = m && m[1] ? parseInt(m[1], 10) : 0;
      const end = m && m[2] ? parseInt(m[2], 10) : stat.size - 1;
      res.writeHead(206, {
        "Content-Range": `bytes ${start}-${end}/${stat.size}`,
        "Accept-Ranges": "bytes",
        "Content-Length": end - start + 1,
        "Content-Type": type,
      });
      fs.createReadStream(filePath, { start, end }).pipe(res);
    } else {
      res.writeHead(200, { "Content-Type": type, "Content-Length": stat.size });
      fs.createReadStream(filePath).pipe(res);
    }
  });
});

function handleTranscribe(req, res) {
  if (!OPENAI_API_KEY) {
    res.writeHead(500, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "OPENAI_API_KEY missing" }));
    return;
  }
  const chunks = [];
  let size = 0;
  req.on("data", (c) => {
    chunks.push(c);
    size += c.length;
    if (size > 25 * 1024 * 1024) req.destroy(); // 25MB guard
  });
  req.on("end", async () => {
    try {
      const buf = Buffer.concat(chunks);
      const type = req.headers["content-type"] || "audio/webm";
      const ext = type.includes("mp4") ? "mp4"
        : type.includes("ogg") ? "ogg"
        : type.includes("wav") ? "wav"
        : type.includes("mpeg") || type.includes("mp3") ? "mp3"
        : "webm";
      if (buf.length < 500) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ text: "" }));
        return;
      }
      const fd = new FormData();
      fd.append("file", new Blob([buf], { type }), `reply.${ext}`);
      fd.append("model", STT_MODEL);
      fd.append("language", "en"); // force English (avoid transliteration of accented English)
      fd.append("prompt", "The student answers in English, e.g. 'fix window' or 'buy dress'.");
      const r = await fetch("https://api.openai.com/v1/audio/transcriptions", {
        method: "POST",
        headers: { Authorization: `Bearer ${OPENAI_API_KEY}` },
        body: fd,
      });
      const data = await r.json();
      res.writeHead(r.ok ? 200 : r.status, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ text: data.text || "", raw: r.ok ? undefined : data }));
    } catch (err) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: String(err) }));
    }
  });
}

server.listen(PORT, () => {
  if (!OPENAI_API_KEY) {
    console.warn("\n  ⚠  No OPENAI_API_KEY found — set it in .env or the environment.");
    console.warn("     The video plays, but spoken answers can't be transcribed.\n");
  }
  console.log(`\n  Interactive video running →  http://localhost:${PORT}\n`);
});
