// Demo mode: rule-based replies used when no GEMINI_API_KEY is configured.
// Every answer is built from the same deterministic helpers the AI receives,
// so the app stays usable (and testable) without an API key.
const T = require("./tenders");

function detectIntent(msg) {
  const m = msg.toLowerCase();
  if (/eligib|qualif|criteria|can i (bid|apply)/.test(m)) return "eligibility";
  if (/corrigend|amend|chang|addend|revis/.test(m)) return "corrigenda";
  if (/price|pricing|rate|quote|l1|benchmark|cost/.test(m)) return "pricing";
  if (/draft|letter|cover|write|response|proposal/.test(m)) return "draft";
  if (/date|deadline|checklist|document|when|submit/.test(m)) return "checklist";
  if (/summar|overview|about (this|the) tender|explain (this|the) tender|scope/.test(m)) return "summary";
  if (/list|open|tenders|closing|show/.test(m)) return "list";
  if (/tender|bid|emd|gem|cppp|ireps|procure|portal/.test(m)) return "help";
  return "offtopic";
}

const table = (head, rows) =>
  [`| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`, ...rows.map((r) => `| ${r.join(" | ")} |`)].join("\n");

function listReply(message = "") {
  const soon = /clos|soon|week|deadline/i.test(message);
  const items = T.list().filter((s) => !soon || (s.status !== "Closed" && s.daysLeft <= 7));
  if (soon && !items.length) return "**No tender closes in the next 7 days.**";
  const rows = items.map((s) => [s.id, s.portal, s.title, T.inr(s.estimatedValue), `${T.fmtDate(s.closingDate)} (${s.status})`]);
  return (soon ? `**${rows.length} tender(s) close in the next 7 days.**\n\n` : `**${rows.length} tenders are synced in your workspace.**\n\n`) +
    table(["ID", "Portal", "Title", "Value", "Closes"], rows) +
    "\n\nSelect a tender on the left to check eligibility, corrigendums, pricing or draft a bid.";
}

function reply(intent, t, profile, message) {
  if (intent === "offtopic")
    return "I can only help with tenders and bidding: eligibility, corrigendums, pricing, deadlines and bid drafts. " +
      "Please ask a question about a tender.";
  if (!t) return intent === "help" ? helpReply() : listReply(message);
  switch (intent) {
    case "eligibility": {
      const e = T.checkEligibility(t, profile);
      const icon = { Met: "Met", "Not met": "**Not met**", Check: "Verify" };
      return `**${e.verdict}** for ${t.id}.\n\n` +
        table(["Criterion", "Required", "Your profile", "Result"], e.rows.map((r) => [r.criterion, r.required, r.yours, icon[r.result]])) +
        (Object.keys(profile || {}).length ? "" : "\n\nTip: fill in your **Company profile** (right panel) for a personalised check.") +
        "\n\n_Verify against the official tender document before submitting._";
    }
    case "corrigenda": {
      if (!t.corrigenda.length) return `**No corrigendum has been issued** for ${t.id} so far. The original terms apply.`;
      const rows = t.corrigenda.flatMap((c) => c.changes.map((ch) => [`#${c.no} (${T.fmtDate(c.date)})`, ch.field, ch.old, `**${ch.new}**`]));
      return `**${t.corrigenda.length} corrigendum(s)** issued for ${t.id}. Latest values override the original tender.\n\n` +
        table(["Corrigendum", "Field", "Old", "New"], rows) +
        "\n\n**Update in your bid:** re-check any document or price that depends on the changed fields.";
    }
    case "pricing": {
      const p = T.comparePricing(t);
      if (!p) return "No price benchmarks are available for this tender.";
      return `**Suggested competitive range: ${p.suggestedRange[0].toLocaleString("en-IN")} to ${p.suggestedRange[1].toLocaleString("en-IN")} (${p.unitLabel}).**\n\n` +
        table(["Benchmark source", "Rate", "Qty"], p.benchmarks.map((b) => [b.source, b.unitPrice.toLocaleString("en-IN"), b.qty || "—"])) +
        `\n\nLowest ${p.min.toLocaleString("en-IN")}, highest ${p.max.toLocaleString("en-IN")}, average ${p.avg.toLocaleString("en-IN")}.` +
        (p.impliedUnitFromEstimate ? ` The buyer's estimate implies about **${p.impliedUnitFromEstimate.toLocaleString("en-IN")} per unit** for ${p.mainQty} units.` : "");
    }
    case "draft": {
      const name = (profile && profile.companyName) || "[Company Name]";
      return `**Draft: technical bid covering letter**\n\n` +
        `To,\nThe Tender Inviting Authority,\n${t.organisation}\n\n` +
        `**Subject:** Submission of bid for "${t.title}", Ref. ${t.refNo}\n\n` +
        `Dear Sir/Madam,\n\nWe, ${name}, submit our bid for the above tender published on ${t.portal}. ` +
        `We have read the tender document${t.corrigenda.length ? ` and corrigendum no. ${t.corrigenda.map((c) => c.no).join(", ")}` : ""} and accept all its terms and conditions without deviation. ` +
        `We confirm that we meet the eligibility criteria and will complete the work within ${t.deliveryDays} days as specified.\n\n` +
        `Yours faithfully,\n[Authorised Signatory]\n[Designation, Date, Seal]\n\n**Enclosures**\n` +
        t.documents.map((d) => `- [ ] ${d}`).join("\n");
    }
    case "checklist":
      return `**Bid closes on ${T.fmtDate(t.closingDate)}** (${T.daysLeft(t)} day(s) left).\n\n` +
        table(["Milestone", "Date", "Status"], T.keyDates(t).map((k) => [k.label, T.fmtDate(k.date), k.past ? "Done" : "Upcoming"])) +
        `\n\n**Documents to upload**\n` + t.documents.map((d) => `- [ ] ${d}`).join("\n") +
        `\n- [ ] EMD: ${t.emd ? T.inr(t.emd) : "not required"}`;
    case "summary":
      return `**${t.title}**\n\n- **Buyer:** ${t.organisation} (${t.portal}, ${t.refNo})\n- **Scope:** ${t.scope}\n` +
        `- **Value:** ${T.inr(t.estimatedValue)}, EMD ${t.emd ? T.inr(t.emd) : "not required"}\n` +
        `- **Eligibility:** turnover ${T.inr(t.eligibility.minAvgTurnover)}, ${t.eligibility.minExperienceYears}+ years, ${t.eligibility.certifications.join(", ")}\n` +
        `- **Deadline:** ${T.fmtDate(t.closingDate)} (${T.status(t)})\n- **Risk:** ${t.penalty}`;
    case "list":
      return listReply(message);
    default:
      return helpReply(t);
  }
}

function helpReply(t) {
  return `I can help you with ${t ? `**${t.id}**` : "your synced tenders"}. Try asking:\n\n` +
    "- *Am I eligible for this tender?*\n- *What changed in the corrigendums?*\n- *Compare pricing with past orders*\n" +
    "- *Draft a covering letter*\n- *Key dates and document checklist*\n\n" +
    "_Demo mode: answers come from built-in rules. Add a Gemini API key for full AI answers and PDF reading._";
}

function respond({ message, tender, profile, hasDocument }) {
  const intent = detectIntent(message);
  let text = reply(intent, tender, profile, message);
  if (hasDocument) text = "_Reading uploaded PDFs needs the Gemini API key. This answer uses the synced tender data instead._\n\n" + text;
  return { intent, text };
}

module.exports = { respond, detectIntent };
