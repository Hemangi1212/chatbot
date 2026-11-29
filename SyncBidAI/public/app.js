/* SyncBid AI - frontend logic (vanilla JS, no framework) */
(() => {
  const $ = (s) => document.querySelector(s);
  const app = $("#app");
  const state = {
    tenders: [], filter: { portal: "", q: "" }, selected: null, detail: null,
    mode: "demo", quickActions: {}, busy: false, controller: null,
    conversations: {},                       // key: tenderId or "all" -> [{role, text, meta}]
    doc: null,                               // { docId, name }
    profile: JSON.parse(localStorage.getItem("sb-profile") || "{}"),
  };
  const convKey = () => state.selected || "all";
  const conv = () => (state.conversations[convKey()] ||= []);

  // ---------------------------------------------------------------- utils
  const inr = (n) => n == null ? "—" : n >= 1e7 ? `₹${(n / 1e7).toFixed(2)} Cr` : n >= 1e5 ? `₹${(n / 1e5).toFixed(2)} L` : "₹" + Number(n).toLocaleString("en-IN");
  const fdate = (iso) => new Date(iso).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const ago = (iso) => { const m = Math.round((Date.now() - new Date(iso)) / 60000); return m < 1 ? "just now" : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`; };
  let toastTimer;
  function toast(msg) { const t = $("#toast"); t.textContent = msg; t.classList.add("show"); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove("show"), 2600); }
  async function api(path, opts = {}) {
    const res = await fetch(path, { headers: { "Content-Type": "application/json" }, ...opts });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  }
  const statusBadge = (t) => t.status === "Closed" ? '<span class="badge closed">Closed</span>'
    : t.status === "Closing soon" ? `<span class="badge soon">${t.daysLeft <= 0 ? "Closes today" : `${t.daysLeft}d left`}</span>`
    : `<span class="badge open">${t.daysLeft}d left</span>`;

  // ---------------------------------------------------------------- sync + list
  function renderSync(sync) {
    if (!sync) return;
    $("#syncTime").textContent = `Last sync ${ago(sync.at)}`;
    $("#syncTime").title = new Date(sync.at).toLocaleString("en-IN");
    $("#portalStats").innerHTML = Object.entries(sync.portals).map(([p, s]) =>
      `<div class="pstat" title="${s.newCorrigenda} corrigendum(s) in the last 7 days"><span class="p badge ${p}">${p}</span><b>${s.open}</b><span>open · ${s.newCorrigenda} new corr.</span></div>`).join("");
  }

  async function loadTenders() {
    const data = await api("/api/tenders");
    state.tenders = data.tenders;
    renderSync(data.lastSync);
    renderList();
  }

  function renderList() {
    const { portal, q } = state.filter;
    const list = state.tenders.filter((t) => (!portal || t.portal === portal) &&
      (!q || `${t.title} ${t.organisation} ${t.refNo} ${t.category}`.toLowerCase().includes(q.toLowerCase())));
    $("#tenderList").innerHTML = list.length ? list.map((t) => `
      <button class="t-card ${t.id === state.selected ? "on" : ""}" data-id="${t.id}" role="option" aria-selected="${t.id === state.selected}">
        <div class="t-row"><span class="badge ${t.portal}">${t.portal}</span>${statusBadge(t)}
          ${t.corrigendumCount ? `<span class="badge corr">${t.corrigendumCount} corr.</span>` : ""}</div>
        <div class="t-title">${esc(t.title)}</div>
        <div class="t-org">${esc(t.organisation)}</div>
        <div class="t-meta"><span>${inr(t.estimatedValue)}</span><span>Closes ${fdate(t.closingDate)}</span></div>
      </button>`).join("") : '<div class="empty-panel">No tenders match.</div>';
    $("#generalBtn").classList.toggle("on", !state.selected);
  }

  $("#syncBtn").addEventListener("click", async () => {
    const btn = $("#syncBtn");
    btn.disabled = true; btn.classList.add("syncing"); btn.querySelector("span").textContent = "Syncing…";
    try {
      const s = await api("/api/sync", { method: "POST", body: JSON.stringify({ portals: ["GeM", "CPPP", "IREPS"] }) });
      await loadTenders(); renderSync(s);
      const total = Object.values(s.portals).reduce((a, p) => a + p.tenders, 0);
      toast(`Synced ${total} tenders from GeM, CPPP and IREPS`);
    } catch (e) { toast(e.message); }
    btn.disabled = false; btn.classList.remove("syncing"); btn.querySelector("span").textContent = "Sync";
  });

  $("#portalFilter").addEventListener("click", (e) => {
    const b = e.target.closest(".chip"); if (!b) return;
    document.querySelectorAll("#portalFilter .chip").forEach((c) => c.classList.toggle("on", c === b));
    state.filter.portal = b.dataset.portal; renderList();
  });
  $("#tenderSearch").addEventListener("input", (e) => { state.filter.q = e.target.value; renderList(); });
  $("#tenderList").addEventListener("click", (e) => { const c = e.target.closest(".t-card"); if (c) selectTender(c.dataset.id); });
  $("#generalBtn").addEventListener("click", () => selectTender(null));

  // ---------------------------------------------------------------- selection + details
  async function selectTender(id) {
    if (state.busy) stopStreaming();
    state.selected = id; state.detail = null;
    renderList(); renderHeader(); renderConversation(); renderQuick();
    app.classList.remove("side-open");
    if (id) {
      const d = await api(`/api/tenders/${id}`);
      state.detail = d; renderHeader(); renderDetails();
    } else renderDetails();
  }

  function renderHeader() {
    const t = state.selected && state.tenders.find((x) => x.id === state.selected);
    $("#ctxTitle").textContent = t ? t.title : "All tenders";
    $("#ctxSub").textContent = t ? `${t.portal} · ${t.refNo} · ${t.organisation}` : "Ask about any synced tender, or pick one for a full analysis";
  }

  async function renderDetails() {
    const el = $("#tab-details");
    if (!state.selected) {
      el.innerHTML = `<div class="empty-panel"><svg class="i" style="width:28px;height:28px"><use href="#i-file"/></svg><p>Select a tender to see key dates, corrigendums and an eligibility check.</p></div>`;
      return;
    }
    if (!state.detail) { el.innerHTML = '<div class="empty-panel">Loading…</div>'; return; }
    const { tender: t, keyDates } = state.detail;
    const nextIdx = keyDates.findIndex((k) => !k.past);
    el.innerHTML = `
      <div class="t-row"><span class="badge ${t.portal}">${t.portal}</span>${statusBadge(t)}</div>
      <div class="d-title">${esc(t.title)}</div>
      <div class="d-org">${esc(t.organisation)} · ${esc(t.location)}</div>
      <div class="facts">
        <div class="fact"><div class="k">Est. value</div><div class="v">${inr(t.estimatedValue)}</div></div>
        <div class="fact"><div class="k">EMD</div><div class="v">${t.emd ? inr(t.emd) : "Nil"}</div></div>
        <div class="fact"><div class="k">Completion</div><div class="v">${t.deliveryDays} days</div></div>
        <div class="fact"><div class="k">Category</div><div class="v" style="font-size:13px">${esc(t.category)}</div></div>
      </div>
      <div class="sec-h">Eligibility <button class="btn sm" id="editProfile">Edit profile</button></div>
      <div id="eligBox"><div class="muted small">Checking…</div></div>
      <div class="sec-h">Key dates</div>
      <ul class="timeline">${keyDates.map((k, i) => `<li class="${k.past ? "past" : i === nextIdx ? "next" : ""}"><div class="tl-l">${k.label}</div><div class="tl-d">${fdate(k.date)}</div></li>`).join("")}</ul>
      <div class="sec-h">Corrigendums (${t.corrigenda.length})</div>
      ${t.corrigenda.length ? t.corrigenda.slice().reverse().map((c) => `
        <div class="corr"><div class="corr-h"><span>#${c.no} ${esc(c.title)}</span><span class="muted">${fdate(c.date)}</span></div>
          ${c.changes.map((ch) => `<div class="corr-c">${esc(ch.field)}: <s>${esc(ch.old)}</s> → <b>${esc(ch.new)}</b></div>`).join("")}</div>`).join("")
        : '<div class="muted small">No corrigendum issued.</div>'}
      <div class="sec-h">Documents required</div>
      <ul class="small" style="margin:0;padding-left:18px;color:var(--text-2)">${t.documents.map((d) => `<li>${esc(d)}</li>`).join("")}</ul>`;
    $("#editProfile").onclick = () => switchTab("profile");
    try {
      const e = await api(`/api/tenders/${t.id}/eligibility`, { method: "POST", body: JSON.stringify({ profile: profilePayload() }) });
      const cls = e.notMet ? "bad" : e.check ? "warn" : "ok";
      const flagged = e.rows.filter((r) => r.result !== "Met");
      $("#eligBox").innerHTML = `<div class="elig ${cls}"><div class="elig-v"><svg class="i"><use href="#i-${cls === "ok" ? "check" : "alert"}"/></svg>${esc(e.verdict)}</div>
        ${flagged.length ? `<ul>${flagged.map((r) => `<li><b>${r.result === "Not met" ? "Missing" : "Verify"}:</b> ${esc(r.required)}</li>`).join("")}</ul>` : ""}</div>`;
    } catch { $("#eligBox").innerHTML = '<div class="muted small">Eligibility check unavailable.</div>'; }
  }

  // ---------------------------------------------------------------- profile
  function profilePayload() {
    const p = state.profile;
    return { ...p, certifications: String(p.certifications || "").split(",").map((s) => s.trim()).filter(Boolean) };
  }
  function fillProfileForm() {
    const f = $("#profileForm");
    for (const el of f.elements) {
      if (!el.name) continue;
      if (el.type === "checkbox") el.checked = Boolean(state.profile[el.name]); else el.value = state.profile[el.name] ?? "";
    }
  }
  $("#profileForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const p = {};
    for (const el of e.target.elements) if (el.name) p[el.name] = el.type === "checkbox" ? el.checked : el.value.trim();
    state.profile = p; localStorage.setItem("sb-profile", JSON.stringify(p));
    toast("Company profile saved"); renderDetails();
  });
  $("#sampleProfile").addEventListener("click", () => {
    state.profile = { companyName: "Sai Infotech Solutions Pvt Ltd", avgTurnover: "24000000", experienceYears: "6",
      similarWork: "Supplied 180 desktops to a state university in 2025 and 140 to a district hospital in 2024",
      certifications: "ISO 9001:2015, BIS registration, ISO 27001", isMSE: true, isStartup: false, hasOEMAuth: true };
    fillProfileForm(); toast("Sample profile filled. Click Save to use it.");
  });

  function switchTab(name) {
    document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("on", t.dataset.tab === name));
    document.querySelectorAll(".tab-body").forEach((b) => b.classList.toggle("on", b.id === "tab-" + name));
    if (matchMedia("(max-width: 1180px)").matches) app.classList.add("panel-open");
    app.classList.remove("no-panel");
  }
  document.querySelectorAll(".tab").forEach((t) => t.addEventListener("click", () => switchTab(t.dataset.tab)));

  // ---------------------------------------------------------------- conversation rendering
  function renderConversation() {
    const box = $("#messages");
    const msgs = conv();
    box.innerHTML = "";
    if (!msgs.length) { box.appendChild(welcomeEl()); return; }
    for (const m of msgs) box.appendChild(m.role === "user" ? userEl(m) : botEl(m));
    box.scrollTop = box.scrollHeight;
  }

  function welcomeEl() {
    const t = state.selected && state.tenders.find((x) => x.id === state.selected);
    const w = document.createElement("section");
    w.className = "welcome";
    const cards = t ? [
      ["Am I eligible?", "Checks turnover, experience and certificates against your profile", "eligibility"],
      ["What changed?", `Summarises ${t.corrigendumCount} corrigendum(s) and their impact`, "corrigenda"],
      ["Compare pricing", "Benchmarks past orders and suggests a quote range", "pricing"],
      ["Draft my cover letter", "A compliant covering letter with an enclosure checklist", "draft"],
    ] : [
      ["Which tenders close this week?", "See deadlines across GeM, CPPP and IREPS", "Which tenders are closing in the next 7 days?"],
      ["Show IT tenders", "Filter the workspace by category", "List the IT hardware and IT services tenders with their values."],
      ["Any new corrigendums?", "Recent changes across all portals", "Which tenders had a corrigendum in the last week, and what changed?"],
      ["Upload a tender PDF", "Attach the official document and ask questions about it", "__upload"],
    ];
    w.innerHTML = `<div class="welcome-icon"><svg class="i"><use href="#i-spark"/></svg></div>
      <h1>${t ? "Ask anything about this tender" : "Stop reading 100-page tenders."}</h1>
      <p>${t ? esc(t.title) + " · closes " + fdate(t.closingDate) : "Ask questions instead. SyncBid AI reads the synced tenders from GeM, CPPP and IREPS and answers with the clause, the date and the number."}</p>
      <div class="suggest">${cards.map(([title, sub, action]) => `<button class="s-card" data-action="${esc(action)}"><b>${title}</b><span>${sub}</span></button>`).join("")}</div>`;
    w.querySelectorAll(".s-card").forEach((c) => c.addEventListener("click", () => {
      const a = c.dataset.action;
      if (a === "__upload") return $("#fileInput").click();
      send(state.quickActions[a] || a);
    }));
    return w;
  }

  function userEl(m) {
    const d = document.createElement("div");
    d.className = "msg user";
    d.innerHTML = `<div class="bubble">${esc(m.text)}${m.attachment ? `<div class="att"><svg class="i"><use href="#i-file"/></svg>${esc(m.attachment)}</div>` : ""}</div>`;
    return d;
  }

  function botEl(m) {
    const d = document.createElement("div");
    d.className = "msg bot" + (m.error ? " error" : "");
    d.innerHTML = `<div class="avatar"><svg class="i"><use href="#i-spark"/></svg></div>
      <div class="body"><div class="content">${m.text ? renderMarkdown(m.text) : '<div class="typing"><span></span><span></span><span></span></div>'}</div>
      <div class="msg-actions">
        <button class="icon-btn" data-act="copy" title="Copy"><svg class="i"><use href="#i-copy"/></svg></button>
        <button class="icon-btn" data-act="doc" title="Download as Word (.doc)"><svg class="i"><use href="#i-download"/></svg></button>
        <span class="meta">${m.meta ? esc(m.meta) : ""}</span></div></div>`;
    d.querySelector('[data-act="copy"]').onclick = () => navigator.clipboard.writeText(m.text).then(() => toast("Copied"));
    d.querySelector('[data-act="doc"]').onclick = () => downloadDoc(m.text);
    return d;
  }

  function downloadDoc(markdown) {
    const html = `<html><head><meta charset="utf-8"><style>body{font-family:Calibri,Arial;font-size:11pt}table{border-collapse:collapse}td,th{border:1px solid #999;padding:4px 8px}</style></head><body>${renderMarkdown(markdown)}</body></html>`;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob(["﻿" + html], { type: "application/msword" }));
    a.download = `SyncBid_${state.selected || "workspace"}_${new Date().toISOString().slice(0, 10)}.doc`;
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  function renderQuick() {
    const labels = { summary: "Summary", eligibility: "Am I eligible?", corrigenda: "Corrigendums", pricing: "Compare pricing", checklist: "Dates & checklist", draft: "Draft cover letter" };
    $("#quick").innerHTML = state.selected ? Object.entries(labels).map(([k, l]) => `<button data-k="${k}">${l}</button>`).join("") : "";
  }
  $("#quick").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) send(state.quickActions[b.dataset.k]); });

  // ---------------------------------------------------------------- sending + streaming
  const input = $("#input");
  const autosize = () => { input.style.height = "auto"; input.style.height = Math.min(input.scrollHeight, 180) + "px"; };
  input.addEventListener("input", autosize);
  input.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("#composer").requestSubmit(); } });
  $("#composer").addEventListener("submit", (e) => { e.preventDefault(); state.busy ? stopStreaming() : send(input.value); });

  function setBusy(b) {
    state.busy = b;
    $("#sendBtn").innerHTML = `<svg class="i"><use href="#i-${b ? "stop" : "send"}"/></svg>`;
    $("#sendBtn").setAttribute("aria-label", b ? "Stop" : "Send");
  }
  function stopStreaming() { state.controller?.abort(); }

  async function send(text) {
    text = String(text || "").trim();
    if (!text || state.busy) return;
    const key = convKey();
    const msgs = conv();
    const history = msgs.filter((m) => !m.error && m.text).map((m) => ({ role: m.role, text: m.text }));
    const userMsg = { role: "user", text, attachment: state.doc?.name };
    const botMsg = { role: "assistant", text: "" };
    msgs.push(userMsg, botMsg);
    renderConversation();
    input.value = ""; autosize();
    setBusy(true);

    const box = $("#messages");
    const botNode = box.lastElementChild;
    const content = botNode.querySelector(".content");
    const started = performance.now();
    let pending = false;
    const paint = () => { if (pending) return; pending = true; requestAnimationFrame(() => { pending = false; content.innerHTML = renderMarkdown(botMsg.text); box.scrollTop = box.scrollHeight; }); };

    state.controller = new AbortController();
    try {
      const res = await fetch("/api/chat", {
        method: "POST", headers: { "Content-Type": "application/json" }, signal: state.controller.signal,
        body: JSON.stringify({ message: text, history, tenderId: state.selected, docId: state.doc?.docId, profile: profilePayload() }),
      });
      if (!res.ok || !res.body) { const d = await res.json().catch(() => ({})); throw new Error(d.error || `Request failed (${res.status})`); }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "", meta = {};
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let idx;
        while ((idx = buf.indexOf("\n\n")) >= 0) {
          const raw = buf.slice(0, idx); buf = buf.slice(idx + 2);
          const ev = (raw.match(/^event: (.*)$/m) || [])[1];
          const data = JSON.parse((raw.match(/^data: (.*)$/m) || [])[1] || "{}");
          if (ev === "meta") meta = data;
          else if (ev === "delta") { botMsg.text += data.text; paint(); }
          else if (ev === "error") throw new Error(data.error);
          else if (ev === "done") meta.ms = data.ms;
        }
      }
      botMsg.meta = `${meta.mode === "gemini" ? meta.model || "Gemini" : "Demo mode"} · ${((meta.ms || performance.now() - started) / 1000).toFixed(1)}s`;
    } catch (err) {
      if (err.name === "AbortError") { botMsg.text += botMsg.text ? "\n\n_(stopped)_" : "_(stopped)_"; }
      else { botMsg.error = true; botMsg.text = `**Something went wrong.** ${err.message}`; }
    }
    setBusy(false);
    if (convKey() === key) renderConversation();
  }

  // ---------------------------------------------------------------- attachments
  $("#attachBtn").addEventListener("click", () => $("#fileInput").click());
  $("#fileInput").addEventListener("change", async (e) => {
    const f = e.target.files[0]; e.target.value = "";
    if (!f) return;
    if (f.size > 10 * 1024 * 1024) return toast("File must be under 10 MB");
    const mimeType = f.type === "text/plain" ? "text/plain" : "application/pdf";
    toast(`Uploading ${f.name}…`);
    const data = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(",")[1]); r.onerror = rej; r.readAsDataURL(f); });
    try {
      const out = await api("/api/upload", { method: "POST", body: JSON.stringify({ name: f.name, mimeType, data }) });
      state.doc = { docId: out.docId, name: out.name };
      $("#attachName").textContent = `${out.name} · ${out.sizeKB} KB`;
      $("#attach").hidden = false;
      toast(out.aiReadable ? "Document attached. Ask a question about it." : "Attached. PDF reading needs the Gemini API key (demo mode).");
      input.focus();
    } catch (err) { toast(err.message); }
  });
  $("#attachRemove").addEventListener("click", () => { state.doc = null; $("#attach").hidden = true; });

  // ---------------------------------------------------------------- chrome: theme, panels
  $("#themeBtn").addEventListener("click", () => {
    const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next; localStorage.setItem("sb-theme", next);
  });
  $("#panelBtn").addEventListener("click", () => {
    if (matchMedia("(max-width: 1180px)").matches) app.classList.toggle("panel-open");
    else app.classList.toggle("no-panel");
  });
  $("#sideBtn").addEventListener("click", () => app.classList.add("side-open"));
  $("#scrim").addEventListener("click", () => app.classList.remove("side-open", "panel-open"));
  $("#clearBtn").addEventListener("click", () => { if (state.busy) stopStreaming(); state.conversations[convKey()] = []; renderConversation(); });

  // ---------------------------------------------------------------- boot
  (async function init() {
    fillProfileForm();
    try {
      const cfg = await api("/api/config");
      state.mode = cfg.mode; state.quickActions = cfg.quickActions;
      const badge = $("#modeBadge");
      badge.textContent = cfg.mode === "gemini" ? "Gemini AI" : "Demo mode";
      badge.className = "mode " + (cfg.mode === "gemini" ? "ai" : "demo");
      badge.title = cfg.mode === "gemini" ? "Answers generated by the Gemini API" : "No API key configured: rule-based answers";
      await loadTenders();
    } catch (e) { toast("Could not reach the server: " + e.message); }
    renderHeader(); renderConversation(); renderDetails(); renderQuick();
    setInterval(() => { const s = state.tenders.length && document.querySelector("#syncTime"); if (s) api("/api/tenders").then((d) => renderSync(d.lastSync)).catch(() => {}); }, 60000);
  })();
})();
