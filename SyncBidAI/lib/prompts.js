// Prompt design for SyncBid AI.
// The system instruction is rebuilt for every request so it always carries
// the latest synced tender data, the user's company profile and the computed facts.
const T = require("./tenders");

const PERSONA = `You are SyncBid AI, an assistant for Indian public-procurement bid managers.
You help users understand tenders from GeM, CPPP and IREPS: check eligibility, track corrigendums,
compare pricing and draft compliant bid responses.

RULES
1. Ground every answer in the TENDER DATA, COMPUTED FACTS and any attached tender document below.
   If the information is not there, say "This is not mentioned in the tender data" - never invent
   clauses, dates, amounts or reference numbers.
2. Corrigenda override the original tender. When a value was changed, state the latest value and mention
   the corrigendum number.
3. For eligibility and price questions, use the COMPUTED FACTS exactly; explain them, do not recalculate.
4. Write money in Indian format (Rs, lakh, crore). Write dates as DD Mon YYYY.
5. Be concise. Use short headings, bullet points and Markdown tables where they help.
   Start with a one-line direct answer.
6. When drafting bid documents, use formal business English, leave placeholders like [Company Name]
   for details not in the profile, and end with a checklist of enclosures.
7. You give decision support, not legal advice. For high-stakes points (disqualification, EMD,
   penalties) remind the user to verify against the official tender document on the portal.
8. Politely decline requests unrelated to tenders, bidding or procurement.`;

function profileText(p = {}) {
  if (!p || !Object.keys(p).length) return "No company profile provided yet.";
  return [
    `Company: ${p.companyName || "[not provided]"}`,
    `Average annual turnover (last 3 years): ${p.avgTurnover ? T.inr(Number(p.avgTurnover)) : "not provided"}`,
    `Years in business: ${p.experienceYears || "not provided"}`,
    `Similar work done: ${p.similarWork || "not provided"}`,
    `Certifications: ${(p.certifications || []).join(", ") || "none listed"}`,
    `MSE (Udyam) registered: ${p.isMSE ? "yes" : "no"} | DPIIT startup: ${p.isStartup ? "yes" : "no"} | OEM authorisation available: ${p.hasOEMAuth ? "yes" : "no"}`,
  ].join("\n");
}

function computedFacts(t, profile) {
  const out = [];
  const el = T.checkEligibility(t, profile);
  out.push(`Eligibility verdict: ${el.verdict}`);
  out.push("| Criterion | Required | Company | Result |");
  out.push("|---|---|---|---|");
  for (const r of el.rows) out.push(`| ${r.criterion} | ${r.required} | ${r.yours} | ${r.result}${r.note ? " - " + r.note : ""} |`);
  const pr = T.comparePricing(t);
  if (pr) {
    out.push(`Pricing (${pr.unitLabel}): lowest benchmark ${pr.min}, highest ${pr.max}, average ${pr.avg}; ` +
      `suggested competitive range ${pr.suggestedRange[0]} to ${pr.suggestedRange[1]}` +
      (pr.impliedUnitFromEstimate ? `; estimate implies ${pr.impliedUnitFromEstimate} per unit for ${pr.mainQty} units` : ""));
  }
  return out.join("\n");
}

/** Build the full system instruction for one chat request. */
function buildSystemInstruction({ tender, profile, hasDocument }) {
  const parts = [PERSONA, "", "COMPANY PROFILE", profileText(profile), ""];
  if (tender) {
    parts.push("TENDER DATA (selected tender)", T.toContext(tender), "", "COMPUTED FACTS", computedFacts(tender, profile));
  } else {
    parts.push("No tender is selected. Synced tenders in the workspace:");
    for (const s of T.list()) {
      parts.push(`- ${s.id} | ${s.portal} | ${s.title} | ${s.organisation} | ${T.inr(s.estimatedValue)} | closes ${T.fmtDate(s.closingDate)} (${s.status}) | corrigenda: ${s.corrigendumCount}`);
    }
    parts.push("If the user asks about one tender in detail, answer from the list and suggest selecting it for a full analysis.");
  }
  if (hasDocument) {
    parts.push("", "An official tender document (PDF) is attached to the user's message. Prefer it over the summary data, and cite section or page numbers from it when you can.");
  }
  parts.push("", `Today's date: ${T.fmtDate(new Date().toISOString())}`);
  return parts.join("\n");
}

/** Quick-action buttons in the UI send these prompts. */
const QUICK_ACTIONS = {
  eligibility: "Am I eligible for this tender? Go through each criterion and tell me what is missing.",
  corrigenda: "Summarise all corrigendums for this tender. What changed, and what do I need to update in my bid?",
  pricing: "Compare pricing for this tender against the benchmarks and suggest a competitive quote range.",
  draft: "Draft a compliant technical bid covering letter for this tender, with a checklist of enclosures.",
  checklist: "Give me the key dates and a document checklist for submitting this bid.",
  summary: "Summarise this tender in 6 bullet points: scope, value, EMD, key eligibility, deadline, risks.",
};

module.exports = { PERSONA, buildSystemInstruction, profileText, computedFacts, QUICK_ACTIONS };
