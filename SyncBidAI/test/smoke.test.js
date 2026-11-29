// Automated tests: run with `npm test`. No API key needed.
// Part A tests the app in demo mode. Part B points the Gemini client at a local
// mock Gemini server, to test streaming, prompt building and model fallback.
const http = require("http");
const assert = require("assert");
const { spawn } = require("child_process");
const path = require("path");

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log("  PASS", name); }
  catch (e) { failed++; console.log("  FAIL", name, "-", e.message); }
}

function startServer(env, port) {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], {
      env: { ...process.env, GEMINI_API_KEY: "", ...env, PORT: String(port) }, stdio: ["ignore", "pipe", "pipe"],
    });
    proc.stdout.on("data", (d) => { if (String(d).includes("running")) resolve(proc); });
    proc.stderr.on("data", (d) => process.stderr.write(d));
    proc.on("exit", (c) => reject(new Error("server exited " + c)));
  });
}

async function chat(base, body) {
  const res = await fetch(base + "/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const raw = await res.text();
  const events = raw.split("\n\n").filter(Boolean).map((b) => ({
    event: (b.match(/^event: (.*)$/m) || [])[1], data: JSON.parse((b.match(/^data: (.*)$/m) || [])[1] || "{}"),
  }));
  return { status: res.status, events, text: events.filter((e) => e.event === "delta").map((e) => e.data.text).join("") };
}

const profile = { companyName: "Test Co", avgTurnover: 24000000, experienceYears: 6, certifications: ["ISO 9001:2015", "BIS registration"], isMSE: true, hasOEMAuth: true };

(async () => {
  // ------------------------------------------------------------ Part A: demo mode
  console.log("Part A - demo mode (no API key)");
  const A = await startServer({}, 3901);
  const a = "http://127.0.0.1:3901";
  try {
    await test("health reports demo mode", async () => {
      const h = await (await fetch(a + "/api/health")).json();
      assert.strictEqual(h.ok, true); assert.strictEqual(h.mode, "demo");
    });
    await test("index page is served", async () => {
      const r = await fetch(a + "/"); assert.strictEqual(r.status, 200);
      assert.ok((await r.text()).includes("SyncBid"));
    });
    await test("static files have correct content type", async () => {
      const r = await fetch(a + "/app.js"); assert.ok(r.headers.get("content-type").includes("javascript"));
    });
    await test("path traversal is blocked", async () => {
      const r = await fetch(a + "/..%2Fserver.js"); assert.ok([403, 404].includes(r.status));
    });
    await test("tender list has 6 tenders over 3 portals", async () => {
      const d = await (await fetch(a + "/api/tenders")).json();
      assert.strictEqual(d.tenders.length, 6);
      assert.deepStrictEqual([...new Set(d.tenders.map((t) => t.portal))].sort(), ["CPPP", "GeM", "IREPS"]);
      assert.strictEqual(d.tenders[d.tenders.length - 1].status, "Closed", "closed tenders sort last");
    });
    await test("portal filter works", async () => {
      const d = await (await fetch(a + "/api/tenders?portal=GeM")).json();
      assert.ok(d.tenders.length === 2 && d.tenders.every((t) => t.portal === "GeM"));
    });
    await test("sync returns per-portal report", async () => {
      const s = await (await fetch(a + "/api/sync", { method: "POST", body: "{}" })).json();
      assert.deepStrictEqual(Object.keys(s.portals).sort(), ["CPPP", "GeM", "IREPS"]);
    });
    await test("tender detail includes dates and pricing", async () => {
      const d = await (await fetch(a + "/api/tenders/GEM-24871")).json();
      assert.strictEqual(d.keyDates.length, 4); assert.ok(d.pricing.avg > 0);
      assert.strictEqual(d.tender.corrigenda.length, 2);
    });
    await test("unknown tender returns 404", async () => {
      assert.strictEqual((await fetch(a + "/api/tenders/NOPE-1")).status, 404);
    });
    await test("eligibility: qualified profile is eligible for GEM-24871", async () => {
      const e = await (await fetch(a + "/api/tenders/GEM-24871/eligibility", { method: "POST", body: JSON.stringify({ profile }) })).json();
      assert.strictEqual(e.notMet, 0, JSON.stringify(e.rows.filter((r) => r.result === "Not met")));
    });
    await test("eligibility: low turnover fails CPPP-77310", async () => {
      const e = await (await fetch(a + "/api/tenders/CPPP-77310/eligibility", { method: "POST", body: JSON.stringify({ profile: { ...profile, avgTurnover: 1000000 } }) })).json();
      assert.ok(e.notMet >= 1); assert.match(e.verdict, /Not eligible/);
    });
    await test("eligibility: startup relaxation applied for CPPP-78044", async () => {
      const e = await (await fetch(a + "/api/tenders/CPPP-78044/eligibility", { method: "POST", body: JSON.stringify({ profile: { isStartup: true, avgTurnover: 100000, experienceYears: 1 } }) })).json();
      assert.strictEqual(e.rows[0].result, "Met"); assert.match(e.rows[0].note, /Startup/);
    });
    await test("chat: eligibility intent streams a table", async () => {
      const r = await chat(a, { message: "Am I eligible?", tenderId: "GEM-24871", profile });
      assert.strictEqual(r.events[0].data.mode, "demo"); assert.ok(r.text.includes("| Criterion"));
      assert.strictEqual(r.events.at(-1).event, "done");
    });
    await test("chat: corrigendum intent lists changes", async () => {
      const r = await chat(a, { message: "What changed in the corrigendum?", tenderId: "GEM-24871" });
      assert.ok(r.text.includes("16 GB DDR4"));
    });
    await test("chat: pricing intent gives a range", async () => {
      const r = await chat(a, { message: "compare pricing", tenderId: "GEM-24871" });
      assert.match(r.text, /Suggested competitive range/);
    });
    await test("chat: draft intent includes enclosures", async () => {
      const r = await chat(a, { message: "draft a cover letter", tenderId: "CPPP-77310", profile });
      assert.ok(r.text.includes("Test Co") && r.text.includes("Enclosures"));
    });
    await test("chat: no tender selected lists tenders", async () => {
      const r = await chat(a, { message: "show open tenders" });
      assert.ok(r.text.includes("tenders are synced"));
    });
    await test("chat: 'closing this week' filters to next 7 days", async () => {
      const r = await chat(a, { message: "Which tenders are closing this week?" });
      assert.match(r.text, /close in the next 7 days/); assert.ok(!r.text.includes("IREPS-41190"), "closed tender excluded");
    });
    await test("chat: off-topic question is declined", async () => {
      const r = await chat(a, { message: "What is the weather today?", tenderId: "GEM-24871" });
      assert.match(r.text, /only help with tenders/);
    });
    await test("chat: empty message rejected", async () => {
      assert.strictEqual((await chat(a, { message: "  " })).status, 400);
    });
    await test("upload: PDF accepted, other types rejected", async () => {
      const ok = await fetch(a + "/api/upload", { method: "POST", body: JSON.stringify({ name: "t.pdf", mimeType: "application/pdf", data: Buffer.from("%PDF-1.4 test").toString("base64") }) });
      assert.strictEqual(ok.status, 200);
      const bad = await fetch(a + "/api/upload", { method: "POST", body: JSON.stringify({ name: "x.exe", mimeType: "application/x-msdownload", data: "AAAA" }) });
      assert.strictEqual(bad.status, 415);
    });
    await test("invalid JSON returns 400", async () => {
      assert.strictEqual((await fetch(a + "/api/chat", { method: "POST", body: "{bad" })).status, 400);
    });
  } finally { A.kill(); }

  // ------------------------------------------------------------ Part B: Gemini client vs mock API
  console.log("Part B - Gemini integration against a mock Gemini API");
  const seen = [];
  const mock = http.createServer((req, res) => {
    let body = ""; req.on("data", (c) => (body += c));
    req.on("end", () => {
      seen.push({ url: req.url, key: req.headers["x-goog-api-key"], body: body ? JSON.parse(body) : null });
      if (req.url.startsWith("/models?")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ models: [
          { name: "models/gemini-2.0-flash", supportedGenerationMethods: ["generateContent"] },
          { name: "models/gemini-3.5-flash", supportedGenerationMethods: ["generateContent"] },
          { name: "models/gemini-3.5-flash-lite", supportedGenerationMethods: ["generateContent"] },
          { name: "models/text-embedding-004", supportedGenerationMethods: ["embedContent"] },
        ] }));
      }
      if (req.url.includes("retired-model")) { res.writeHead(404); return res.end(JSON.stringify({ error: { message: "model not found" } })); }
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write('data: {"candidates":[{"content":{"parts":[{"text":"You are **eligible** "}]}}]}\n\n');
      res.write('data: {"candidates":[{"content":{"parts":[{"text":"for GEM-24871."}]},"finishReason":"STOP"}],"usageMetadata":{"totalTokenCount":42}}\n\n');
      res.end();
    });
  }).listen(3950);

  const B = await startServer({ GEMINI_API_KEY: "test-key", GEMINI_MODEL: "retired-model", GEMINI_API_BASE: "http://127.0.0.1:3950" }, 3902);
  const b = "http://127.0.0.1:3902";
  try {
    await test("health reports gemini mode", async () => {
      assert.strictEqual((await (await fetch(b + "/api/health")).json()).mode, "gemini");
    });
    let r;
    await test("retired model -> lists models and retries with newest flash", async () => {
      r = await chat(b, { message: "Am I eligible?", tenderId: "GEM-24871", profile, history: [{ role: "user", text: "hi" }, { role: "assistant", text: "Hello" }] });
      assert.ok(seen.some((s) => s.url.startsWith("/models?")));
      assert.ok(seen.at(-1).url.includes("/models/gemini-3.5-flash:streamGenerateContent"), seen.at(-1).url);
      assert.strictEqual(r.events.at(-1).data.model, "gemini-3.5-flash");
    });
    await test("streamed text is reassembled", async () => assert.strictEqual(r.text, "You are **eligible** for GEM-24871."));
    await test("API key sent in header, not URL", async () => {
      const last = seen.at(-1); assert.strictEqual(last.key, "test-key"); assert.ok(!last.url.includes("test-key"));
    });
    await test("system prompt carries tender data, profile and computed facts", async () => {
      const sys = seen.at(-1).body.systemInstruction.parts[0].text;
      for (const s of ["GEM/2026/B/5524871", "Test Co", "COMPUTED FACTS", "Corrigenda", "16 GB DDR4", "Eligibility verdict"]) assert.ok(sys.includes(s), "missing " + s);
    });
    await test("history mapped to user/model roles", async () => {
      const roles = seen.at(-1).body.contents.map((c) => c.role);
      assert.deepStrictEqual(roles, ["user", "model", "user"]);
    });
    await test("uploaded PDF sent as inlineData", async () => {
      const up = await (await fetch(b + "/api/upload", { method: "POST", body: JSON.stringify({ name: "t.pdf", mimeType: "application/pdf", data: Buffer.from("%PDF-1.4").toString("base64") }) })).json();
      await chat(b, { message: "What is the EMD?", docId: up.docId });
      const parts = seen.at(-1).body.contents.at(-1).parts;
      assert.strictEqual(parts[0].inlineData.mimeType, "application/pdf");
      assert.ok(seen.at(-1).body.systemInstruction.parts[0].text.includes("tender document (PDF) is attached"));
    });
  } finally { B.kill(); mock.close(); }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
