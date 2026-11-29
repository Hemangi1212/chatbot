// Tender data store + deterministic analysis helpers.
// The numbers in eligibility checks and price comparisons are computed HERE,
// in plain JavaScript, and handed to the AI as facts, so the model explains
// results instead of doing arithmetic it might get wrong.
const fs = require("fs");
const path = require("path");

const DATA_FILE = path.join(__dirname, "..", "data", "tenders.json");
const PORTALS = ["GeM", "CPPP", "IREPS"];
const DAY = 24 * 60 * 60 * 1000;

let tenders = [];
let lastSync = null;          // { at, portals: {GeM:{count, corrigenda}, ...} }

function dateFromOffset(offset, base) {
  const d = new Date(base);
  d.setHours(offset === undefined ? 0 : 17, 0, 0, 0);   // tenders close at 17:00
  d.setTime(d.getTime() + offset * DAY);
  return d.toISOString();
}

function fmtDate(iso) {
  return new Date(iso).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}

function inr(n) {
  if (n === null || n === undefined) return "—";
  if (n >= 1e7) return `Rs ${(n / 1e7).toFixed(2)} crore`;
  if (n >= 1e5) return `Rs ${(n / 1e5).toFixed(2)} lakh`;
  return "Rs " + Number(n).toLocaleString("en-IN");
}

/** Load the sample file and turn day offsets into real dates relative to today. */
function load() {
  const raw = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
  const base = new Date();
  tenders = raw.tenders.map((t) => {
    const out = { ...t };
    for (const k of ["published", "preBid", "closing", "opening"]) {
      out[k + "Date"] = dateFromOffset(t[k + "Day"], base);
      delete out[k + "Day"];
    }
    out.corrigenda = (t.corrigenda || []).map((c) => ({
      no: c.no, title: c.title, date: dateFromOffset(c.day, base),
      changes: c.changes.map((ch) => ch.oldDay !== undefined
        ? { field: ch.field, old: fmtDate(dateFromOffset(ch.oldDay, base)), new: fmtDate(dateFromOffset(ch.newDay, base)) }
        : ch),
    }));
    return out;
  });
  return tenders;
}

function status(t, now = Date.now()) {
  const closing = new Date(t.closingDate).getTime();
  if (closing < now) return "Closed";
  if (closing - now <= 3 * DAY) return "Closing soon";
  return "Open";
}

function daysLeft(t, now = Date.now()) {
  return Math.ceil((new Date(t.closingDate).getTime() - now) / DAY);
}

function summary(t) {
  return {
    id: t.id, portal: t.portal, refNo: t.refNo, title: t.title, organisation: t.organisation,
    category: t.category, location: t.location, estimatedValue: t.estimatedValue, emd: t.emd,
    closingDate: t.closingDate, status: status(t), daysLeft: daysLeft(t),
    corrigendumCount: t.corrigenda.length,
    latestCorrigendum: t.corrigenda.length ? t.corrigenda[t.corrigenda.length - 1].date : null,
  };
}

function list({ portal, q, status: st } = {}) {
  return tenders
    .filter((t) => !portal || t.portal === portal)
    .filter((t) => !st || status(t) === st)
    .filter((t) => !q || `${t.title} ${t.organisation} ${t.category} ${t.refNo}`.toLowerCase().includes(q.toLowerCase()))
    .map(summary)
    .sort((a, b) => (a.status === "Closed") - (b.status === "Closed") || new Date(a.closingDate) - new Date(b.closingDate));
}

function get(id) {
  const t = tenders.find((x) => x.id === id);
  return t ? { ...t, status: status(t), daysLeft: daysLeft(t) } : null;
}

/** Simulated synchronisation: reloads the sample set and reports per-portal counts. */
function sync(portals = PORTALS) {
  load();
  const report = {};
  for (const p of portals) {
    const ts = tenders.filter((t) => t.portal === p);
    const recentCorr = ts.flatMap((t) => t.corrigenda).filter((c) => Date.now() - new Date(c.date) <= 7 * DAY).length;
    report[p] = { tenders: ts.length, open: ts.filter((t) => status(t) !== "Closed").length, newCorrigenda: recentCorr };
  }
  lastSync = { at: new Date().toISOString(), portals: report, mode: "sample-data" };
  return lastSync;
}

// ---------------------------------------------------------------- analysis
const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();

function certMatches(required, owned) {
  const r = norm(required);
  return owned.some((o) => {
    const n = norm(o);
    if (!n) return false;
    if (r.includes(n) || n.includes(r)) return true;
    // match on the identifying token pair, e.g. "iso 9001", "iso 27001", "cmmi level"
    const key = n.split(" ").slice(0, 2).join(" ");
    return key.length >= 3 && r.includes(key);
  });
}

function startupRelaxed(t) {
  const text = JSON.stringify(t).toLowerCase();
  return /startups? (are |may get )?(exempt|relaxation)/.test(text);
}

/**
 * Rule-based eligibility check of a company profile against a tender.
 * Returns rows of { criterion, required, yours, result: "Met" | "Not met" | "Check" }.
 */
function checkEligibility(t, p = {}) {
  const e = t.eligibility;
  const rows = [];
  const relaxed = p.isStartup && startupRelaxed(t);
  const turnover = Number(p.avgTurnover) || 0;
  const years = Number(p.experienceYears) || 0;
  const owned = (p.certifications || []).filter(Boolean);

  rows.push({
    criterion: `Average annual turnover (last ${e.turnoverYears} years)`,
    required: `${inr(e.minAvgTurnover)} or more`,
    yours: turnover ? inr(turnover) : "Not provided",
    result: relaxed ? "Met" : !turnover ? "Check" : turnover >= e.minAvgTurnover ? "Met" : "Not met",
    note: relaxed ? "Startup relaxation applies (see corrigendum)" : "",
  });
  rows.push({
    criterion: "Years in business",
    required: `${e.minExperienceYears} years or more`,
    yours: years ? `${years} years` : "Not provided",
    result: relaxed ? "Met" : !years ? "Check" : years >= e.minExperienceYears ? "Met" : "Not met",
    note: relaxed ? "Startup relaxation applies" : "",
  });
  rows.push({
    criterion: "Similar work experience",
    required: e.similarWork,
    yours: p.similarWork ? p.similarWork : "Not provided",
    result: "Check",
    note: "Compare your work orders with the requirement",
  });
  for (const c of e.certifications) {
    const ok = certMatches(c, owned);
    rows.push({ criterion: "Certificate / registration", required: c, yours: ok ? "Available" : "Not in profile", result: ok ? "Met" : "Not met", note: "" });
  }
  if (e.oemAuthorization) {
    rows.push({ criterion: "OEM authorisation (MAF)", required: "Required", yours: p.hasOEMAuth ? "Available" : "Not in profile", result: p.hasOEMAuth ? "Met" : "Not met", note: "" });
  }
  const emdExempt = t.emd === 0 || (p.isMSE && /mse/i.test(t.emdExemption)) || (p.isStartup && /startup/i.test(t.emdExemption));
  rows.push({
    criterion: "EMD (bid security)",
    required: t.emd ? inr(t.emd) : "Not required",
    yours: emdExempt ? "Exempt / not required" : "Must be paid",
    result: emdExempt ? "Met" : "Check",
    note: t.emdExemption,
  });

  const notMet = rows.filter((r) => r.result === "Not met").length;
  const check = rows.filter((r) => r.result === "Check").length;
  const verdict = notMet ? "Not eligible as per profile" : check ? "Likely eligible; verify flagged items" : "Eligible as per profile";
  return { tenderId: t.id, verdict, notMet, check, rows };
}

/** Price benchmark statistics computed from historical rates. */
function comparePricing(t) {
  const b = t.priceBenchmarks || [];
  if (!b.length) return null;
  const prices = b.map((x) => x.unitPrice);
  const avg = prices.reduce((a, c) => a + c, 0) / prices.length;
  const min = Math.min(...prices), max = Math.max(...prices);
  const mainQty = t.boq && t.boq[0] && b[0].qty !== null && t.boq[0].unit !== "Lot" ? t.boq[0].qty : null;
  const unitLabel = b[0].unitLabel || "per unit";
  return {
    tenderId: t.id, unitLabel, benchmarks: b,
    min, max, avg: Math.round(avg * 100) / 100,
    suggestedRange: [Math.round(min * 0.99 * 100) / 100, Math.round(avg * 100) / 100],
    impliedUnitFromEstimate: mainQty ? Math.round(t.estimatedValue / mainQty) : null,
    mainQty,
  };
}

function keyDates(t) {
  return [
    ["Published", t.publishedDate], ["Pre-bid meeting", t.preBidDate],
    ["Bid closing", t.closingDate], ["Technical bid opening", t.openingDate],
  ].map(([label, d]) => ({ label, date: d, past: new Date(d) < new Date() }));
}

/** Compact plain-text version of one tender, used as grounding context for the AI. */
function toContext(t) {
  const lines = [
    `TENDER ${t.id} | Portal: ${t.portal} | Ref: ${t.refNo}`,
    `Title: ${t.title}`,
    `Buyer: ${t.organisation} | Location: ${t.location} | Category: ${t.category}`,
    `Estimated value: ${inr(t.estimatedValue)} | EMD: ${t.emd ? inr(t.emd) : "Not required"} (${t.emdExemption})`,
    `Status: ${status(t)} (${daysLeft(t)} days to closing)`,
    `Key dates: ${keyDates(t).map((k) => `${k.label} ${fmtDate(k.date)}`).join("; ")}`,
    `Scope: ${t.scope}`,
    `Technical specifications: ${t.specs.join("; ")}`,
    `BOQ: ${t.boq.map((b) => `${b.item} - ${b.qty} ${b.unit}`).join("; ")}`,
    `Eligibility: average turnover ${inr(t.eligibility.minAvgTurnover)} over ${t.eligibility.turnoverYears} years; ` +
      `${t.eligibility.minExperienceYears}+ years experience; similar work: ${t.eligibility.similarWork}; ` +
      `certifications: ${t.eligibility.certifications.join(", ")}; OEM authorisation: ${t.eligibility.oemAuthorization ? "required" : "not required"}; ` +
      `MSE: ${t.eligibility.mseReservation}`,
    `Delivery/completion: ${t.deliveryDays} days | Payment: ${t.paymentTerms} | Penalty: ${t.penalty}`,
    `Documents required: ${t.documents.join("; ")}`,
  ];
  if (t.corrigenda.length) {
    lines.push("Corrigenda (latest overrides earlier terms):");
    for (const c of t.corrigenda) {
      lines.push(`  #${c.no} on ${fmtDate(c.date)} - ${c.title}: ` +
        c.changes.map((ch) => `${ch.field}: "${ch.old}" -> "${ch.new}"`).join("; "));
    }
  } else lines.push("Corrigenda: none issued.");
  const pr = comparePricing(t);
  if (pr) {
    lines.push(`Price benchmarks (${pr.unitLabel}): ` + pr.benchmarks.map((b) => `${b.source}: ${b.unitPrice}${b.qty ? ` (qty ${b.qty})` : ""}`).join("; "));
  }
  return lines.join("\n");
}

module.exports = {
  PORTALS, load, list, get, sync, status, daysLeft, checkEligibility, comparePricing,
  keyDates, toContext, inr, fmtDate, getLastSync: () => lastSync, all: () => tenders,
};
