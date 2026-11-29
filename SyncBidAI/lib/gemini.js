// Minimal Gemini API client using Node's built-in fetch (no SDK needed).
// Docs: https://ai.google.dev/api/generate-content
// GEMINI_API_BASE is only overridden by the automated tests (mock server).
const API = process.env.GEMINI_API_BASE || "https://generativelanguage.googleapis.com/v1beta";

let activeModel = process.env.GEMINI_MODEL || "gemini-flash-latest";

function apiKey() {
  return process.env.GEMINI_API_KEY || "";
}

function isConfigured() {
  return Boolean(apiKey());
}

/** Pick the newest available "flash" model that supports generateContent. */
async function discoverModel() {
  const res = await fetch(`${API}/models?pageSize=200`, { headers: { "x-goog-api-key": apiKey() } });
  if (!res.ok) throw new Error(`Could not list models (HTTP ${res.status})`);
  const { models = [] } = await res.json();
  const usable = models
    .filter((m) => (m.supportedGenerationMethods || []).includes("generateContent"))
    .map((m) => m.name.replace(/^models\//, ""))
    .filter((n) => /flash/.test(n) && !/(image|tts|audio|live|thinking|exp|lite)/.test(n));
  usable.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  if (!usable.length) throw new Error("No Gemini flash model available for this API key");
  return usable[0];
}

/**
 * Convert chat history to Gemini "contents".
 * history: [{ role: "user" | "assistant", text }]
 * attachment: { mimeType, data(base64) } attached to the latest user turn
 */
function toContents(history, message, attachment) {
  const contents = history.slice(-12).map((h) => ({
    role: h.role === "assistant" ? "model" : "user",
    parts: [{ text: String(h.text || "").slice(0, 8000) }],
  }));
  const parts = [];
  if (attachment) parts.push({ inlineData: { mimeType: attachment.mimeType, data: attachment.data } });
  parts.push({ text: message });
  contents.push({ role: "user", parts });
  return contents;
}

/**
 * Stream a response. Calls onText(chunk) for every piece of text.
 * Returns { model, text, usage }.
 */
async function streamChat({ system, history, message, attachment, onText, signal, _retried }) {
  const body = {
    systemInstruction: { parts: [{ text: system }] },
    contents: toContents(history, message, attachment),
    generationConfig: { temperature: 0.3, topP: 0.9, maxOutputTokens: 4096 },
  };
  const res = await fetch(`${API}/models/${activeModel}:streamGenerateContent?alt=sse`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey() },
    body: JSON.stringify(body),
    signal,
  });

  if (!res.ok) {
    const errText = await res.text();
    // Model name retired or unknown -> discover a current one and retry once.
    if (res.status === 404 && !_retried) {
      activeModel = await discoverModel();
      return streamChat({ system, history, message, attachment, onText, signal, _retried: true });
    }
    let msg = `Gemini API error (HTTP ${res.status})`;
    try { msg = JSON.parse(errText).error.message || msg; } catch { /* keep default */ }
    const err = new Error(msg);
    err.status = res.status;
    throw err;
  }

  // Parse Server-Sent Events: lines of "data: {json}"
  const decoder = new TextDecoder();
  let buffer = "", full = "", usage = null;
  for await (const chunk of res.body) {
    buffer += decoder.decode(chunk, { stream: true });
    let idx;
    while ((idx = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (!line.startsWith("data:")) continue;
      const json = JSON.parse(line.slice(5));
      const cand = json.candidates && json.candidates[0];
      const text = cand && cand.content && cand.content.parts
        ? cand.content.parts.filter((p) => p.text && !p.thought).map((p) => p.text).join("")
        : "";
      if (text) { full += text; onText(text); }
      if (json.usageMetadata) usage = json.usageMetadata;
      if (cand && cand.finishReason === "SAFETY") onText("\n\n_Response stopped by the safety filter._");
    }
  }
  return { model: activeModel, text: full, usage };
}

module.exports = { streamChat, isConfigured, getModel: () => activeModel, discoverModel };
