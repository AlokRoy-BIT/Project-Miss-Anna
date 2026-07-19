// Vercel serverless function — POST /api/transcribe
// Receives the recorded audio bytes from the browser and forwards them to OpenAI
// speech-to-text. The OPENAI_API_KEY lives in Vercel's environment variables and
// never reaches the browser. (Locally, the same route is served by ../server.js.)

const STT_MODEL = process.env.STT_MODEL || "gpt-4o-mini-transcribe";

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.status(405).json({ error: "Method not allowed" });
    return;
  }
  const key = process.env.OPENAI_API_KEY;
  if (!key) {
    res.status(500).json({ error: "OPENAI_API_KEY missing" });
    return;
  }

  try {
    // Read the raw request body (audio bytes). Vercel does not parse binary bodies,
    // so we either get a Buffer on req.body or read the stream ourselves.
    let buf;
    if (Buffer.isBuffer(req.body)) {
      buf = req.body;
    } else {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      buf = Buffer.concat(chunks);
    }
    if (!buf || buf.length < 500) {
      res.status(200).json({ text: "" });
      return;
    }

    const type = req.headers["content-type"] || "audio/webm";
    const ext = type.includes("mp4") ? "mp4"
      : type.includes("ogg") ? "ogg"
      : type.includes("wav") ? "wav"
      : type.includes("mpeg") || type.includes("mp3") ? "mp3"
      : "webm";

    const fd = new FormData();
    fd.append("file", new Blob([buf], { type }), `reply.${ext}`);
    fd.append("model", STT_MODEL);
    fd.append("language", "en"); // force English (avoid transliteration of accented English)
    fd.append("prompt", "The student answers in English, e.g. 'fix window' or 'buy dress'.");

    const r = await fetch("https://api.openai.com/v1/audio/transcriptions", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}` },
      body: fd,
    });
    const data = await r.json();
    res.status(r.ok ? 200 : r.status).json({ text: data.text || "", raw: r.ok ? undefined : data });
  } catch (err) {
    res.status(500).json({ error: String(err) });
  }
}
