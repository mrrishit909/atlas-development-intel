// The expensive end of the workflow: the investment-committee agent (opus tier) consumes only compact structured findings
// and pro forma totals, never comps, rule text or hazard records. It extracts the assumptions each pro forma rests on, checks
// each against the evidence types that would justify it (a rules table, like a red team), re-runs the deterministic pro forma
// with the challenged assumptions adjusted, ranks the programs on the adjusted numbers and writes the recommendation memo.
import type { Finding } from "@atlas/agents";
import { proFormaCore } from "./calculators.ts";
import type { Assumption, Assumptions, Challenge, Program, ProForma, Recommendation } from "./types.ts";

export interface CommitteeInput {
  parcel: { id: string; address: string; district: string; floodZone: string; lotSqft: number };
  programs: Pick<Program, "id" | "name" | "kind" | "floors" | "heightFt" | "units" | "affordableUnits" | "gfaSqft" | "resGfaSqft" | "retailGfaSqft" | "parkingStalls" | "footprintSqft">[];
  proformas: Pick<ProForma, "programId" | "totalCost" | "stabilizedNoi" | "yieldOnCost" | "irr" | "npv" | "assumptions">[];
  findings: Finding[];   // compact findings from the due-diligence agents (data only, no raw inputs)
  warnings: string[];
}

const pct = (x: number, d = 1) => `${(x * 100).toFixed(d)}%`;
const money = (x: number) => `$${(x / 1e6).toFixed(1)}M`;

export function deliberate(i: CommitteeInput): { recommendation: Recommendation; challenges: Challenge[]; confidence: number; assumptions: string[] } {
  const d = (t: string) => (i.findings.find((f) => f.type === t)?.data ?? {}) as Record<string, number | string | boolean | null>;
  const fid = (t: string) => i.findings.filter((f) => f.type === t).map((f) => f.id);
  const ev = (t: string) => i.findings.filter((f) => f.type === t).flatMap((f) => f.evidence);
  const resRent = d("res_rent"), retRent = d("retail_rent"), retDemand = d("retail_demand"), resDemand = d("res_demand"), land = d("land_value"), caps = d("cap_rates"), flood = d("flood_risk"), bonus = d("height_bonus"), cont = d("contamination");
  const retailPrograms = i.programs.filter((p) => p.retailGfaSqft > 0).map((p) => p.id), bonusPrograms = i.programs.filter((p) => p.kind === "mixed_use_bonus").map((p) => p.id), all = i.programs.map((p) => p.id);
  const a0 = i.proformas[0]?.assumptions;
  const assumptions: Assumption[] = [];
  const A = (id: string, programIds: string[], kind: string, text: string, evidence: string[], basis: string[], findingIds: string[]) => { if (programIds.length) assumptions.push({ id, programIds, kind, text, evidence, basis, findingIds }); };
  A("a-res-rent", all, "res_rent", `Residential rent of $${a0?.resRentPsf}/sf/yr at ${pct(a0?.resOccupancy ?? 0, 0)} occupancy, from ${resRent.n ?? 0} comps.`, ev("res_rent"), ["res_rent"], fid("res_rent"));
  A("a-retail", retailPrograms, "retail_income", `Ground-floor retail leases at $${a0?.retailRentPsf}/sf/yr and ${pct(a0?.retailOccupancy ?? 0, 0)} occupancy (comp rents).`, ev("retail_rent"), ["retail_rent", "retail_demand"], [...fid("retail_rent"), ...fid("retail_demand")]);
  A("a-flood", all, "flood_cost", `Construction cost carries ${a0?.floodMitigationPsf ? `$${a0.floodMitigationPsf}/sf of floodproofing` : "no floodproofing or elevation cost"}.`, ev("flood_risk"), ["flood_risk"], fid("flood_risk"));
  A("a-bonus", bonusPrograms, "height_bonus", `The ${bonus.bonusFt ?? 0} ft height bonus applies to this parcel (Transit Overlay, ≥10% affordable units).`, ev("height_bonus"), ["height_bonus"], fid("height_bonus"));
  A("a-land", all, "land_value", `Land at $${a0?.landValuePsf}/sf from ${land.n ?? 0} sales.`, ev("land_value"), ["land_value"], fid("land_value"));
  A("a-growth", all, "rent_growth", `Rents grow ${pct(a0?.rentGrowth ?? 0)}/yr through the hold with ${resDemand.monthsOfSupply ?? "?"} months of pipeline supply.`, ev("res_demand"), ["res_demand"], fid("res_demand"));
  A("a-cap", all, "exit_cap", `Exit at a ${pct(a0?.exitCapRes ?? 0, 2)} residential cap rate${retailPrograms.length ? ` and ${pct(a0?.exitCapRetail ?? 0, 2)} retail` : ""}.`, ev("cap_rates"), ["cap_rates"], fid("cap_rates"));

  // the rules table: what evidence each assumption kind needs, and the adjustment when it is missing or contradicted
  const challenges: Challenge[] = assumptions.map((a): Challenge => {
    const has = (t: string) => i.findings.some((f) => f.type === t);
    const missing = a.basis.filter((b) => !has(b));
    if (missing.length) return { assumptionId: a.id, verdict: "unsupported", reason: `no ${missing.join(", ")} finding was returned`, missingEvidence: missing, request: `re-run the ${missing[0].split("_")[0]} agent or supply the evidence by hand` };
    switch (a.kind) {
      case "res_rent": return Number(resRent.n) >= 8 ? ok(a) : { assumptionId: a.id, verdict: "weak", reason: `only ${resRent.n} residential rent comps`, missingEvidence: ["res_rent (≥ 8 comps)"], request: "broker opinion of value or a wider comp radius", adjustment: { resRentPsf: Number(a0?.resRentPsf) * 0.95 } };
      case "retail_income": return Number(retDemand.vacancyRetail) > 0.1
        ? { assumptionId: a.id, verdict: "unsupported", reason: `the market agent found ${pct(Number(retDemand.vacancyRetail))} retail vacancy${Number(retRent.concessions) ? ` and ${retRent.concessions} comps with free-rent concessions` : ""}; comp rents at ${pct(a0?.retailOccupancy ?? 0, 0)} occupancy are not what this submarket is delivering`, missingEvidence: ["signed LOIs or pre-leasing for the ground floor", "retail_demand with vacancy ≤ 10%"], request: `pre-leasing commitments for at least half of the ground-floor retail, or underwrite retail at ${pct(Number(retDemand.impliedOccupancy), 0)} occupancy and a 10% rent discount`, adjustment: { retailOccupancy: Number(retDemand.impliedOccupancy), retailRentPsf: Number(a0?.retailRentPsf) * 0.9 } }
        : ok(a);
      case "flood_cost": return flood.zone === "X" || Number(a0?.floodMitigationPsf) > 0 ? ok(a)
        : { assumptionId: a.id, verdict: "weak", reason: `the parcel is in flood zone ${flood.zone} (base flood elevation ${flood.bfeFt} ft) and the pro forma carries no elevation or floodproofing cost`, missingEvidence: ["floodproofing cost estimate", "geotechnical report"], request: `a floodproofing or elevation estimate to design flood elevation ${flood.designFloodElevationFt} ft; the committee applies $${flood.zone === "VE" ? 90 : 45}/sf of footprint meanwhile`, adjustment: { floodMitigationPsf: flood.zone === "VE" ? 90 : 45 } };
      case "height_bonus": return bonus.overlayResolved && bonus.applies ? ok(a) : { assumptionId: a.id, verdict: "unsupported", reason: bonus.overlayResolved ? "the bonus does not apply to this parcel" : "overlay membership was not resolved", missingEvidence: ["height_bonus with overlayResolved = true"], request: "the parcel's overlay record from the zoning map" };
      case "land_value": return Number(land.n) >= 4 ? ok(a) : { assumptionId: a.id, verdict: "weak", reason: `only ${land.n} land sales`, missingEvidence: ["land_value (≥ 4 sales)"], request: "an appraisal or option price", adjustment: { landValuePsf: Number(a0?.landValuePsf) * 1.1 } };
      case "rent_growth": return Number(resDemand.monthsOfSupply) <= 24 ? ok(a) : { assumptionId: a.id, verdict: "weak", reason: `${resDemand.monthsOfSupply} months of pipeline supply against 12-month absorption; ${pct(a0?.rentGrowth ?? 0)} growth through lease-up is optimistic`, missingEvidence: ["res_demand with ≤ 24 months of supply"], request: "a lease-up study of the delivered pipeline; the committee underwrites 1.8% growth meanwhile", adjustment: { rentGrowth: 0.018 } };
      case "exit_cap": return Number(caps.capRateRes) > 0 ? ok(a) : { assumptionId: a.id, verdict: "unsupported", reason: "no cap-rate evidence", missingEvidence: ["cap_rates"], request: "investment sales comps" };
      default: return ok(a);
    }
  });
  function ok(a: Assumption): Challenge { return { assumptionId: a.id, verdict: "supported", reason: "evidence of the required kinds is present and consistent", missingEvidence: [], request: "" }; }

  // adjusted pro forma per program: apply every non-supported assumption's adjustment that applies to it
  const ranking = i.programs.map((p) => {
    const pf = i.proformas.find((x) => x.programId === p.id)!;
    const adj: Partial<Assumptions> = {};
    for (const c of challenges) { const a = assumptions.find((x) => x.id === c.assumptionId)!; if (c.verdict !== "supported" && c.adjustment && a.programIds.includes(p.id)) Object.assign(adj, c.adjustment); }
    const core = proFormaCore({ ...pf.assumptions, ...adj }, p, i.parcel.lotSqft);
    return { programId: p.id, irr: pf.irr, adjustedIrr: +core.irr.toFixed(4), yieldOnCost: pf.yieldOnCost, adjustedYoc: +core.yoc.toFixed(4), rank: 0 };
  }).sort((a, b) => b.adjustedIrr - a.adjustedIrr).map((r, k) => ({ ...r, rank: k + 1 }));
  const none = { programId: "none", irr: NaN, adjustedIrr: NaN, yieldOnCost: NaN, adjustedYoc: NaN, rank: 0 };
  const top = ranking[0] ?? none, headline = [...ranking].sort((a, b) => b.irr - a.irr)[0] ?? none;
  const name = (id: string) => (id === "none" ? "no costed program" : i.programs.find((p) => p.id === id)?.name ?? id);
  const flagged = challenges.filter((c) => c.verdict !== "supported");
  const rationale = [
    `On the pro formas as submitted, ${name(headline.programId)} has the highest IRR (${pct(headline.irr)}); after the committee's adjustments ${top.programId === headline.programId ? "it still ranks first" : `${name(top.programId)} ranks first`} at ${pct(top.adjustedIrr)} (yield on cost ${pct(top.adjustedYoc, 2)}).`,
    ...flagged.map((c) => { const a = assumptions.find((x) => x.id === c.assumptionId)!; return `${c.verdict === "unsupported" ? "Unsupported" : "Weak"}: ${a.text} ${c.reason}.`; }),
    ...ranking.slice(1).map((r) => `${name(r.programId)}: ${pct(r.irr)} submitted, ${pct(r.adjustedIrr)} adjusted.`),
  ];
  const risks = [
    ...(flood.zone !== "X" ? [`Flood zone ${flood.zone}: ground floor to ${flood.designFloodElevationFt} ft design flood elevation; ${String(flood.mitigation)}.`] : []),
    ...(cont.records ? [`${cont.records} cleanup-site record(s) nearby, nearest ${cont.nearestM} m: ${String(cont.recommendation)}.`] : []),
    ...(Number(resDemand.monthsOfSupply) > 18 ? [`${resDemand.monthsOfSupply} months of residential supply in the pipeline.`] : []),
  ];
  const recommendation: Recommendation = {
    title: `${i.parcel.address}: ${name(top.programId)} recommended${flagged.length ? `, subject to ${flagged.length} condition${flagged.length > 1 ? "s" : ""}` : ""}`,
    recommended: top.programId, confidence: +(challenges.filter((c) => c.verdict === "supported").length / Math.max(1, challenges.length)).toFixed(2),
    ranking, rationale, assumptions, risks, conditions: flagged.map((c) => c.request),
  };
  return { recommendation, challenges, confidence: recommendation.confidence, assumptions: ["the deterministic pro forma is the committee's model; adjustments are applied to it, not reasoned about"] };
}

export function memoMarkdown(r: Recommendation, challenges: Challenge[], programs: Pick<Program, "id" | "name" | "floors" | "units" | "retailGfaSqft">[], proformas: Pick<ProForma, "programId" | "totalCost" | "stabilizedNoi">[], approvedBy: string, at: string) {
  const name = (id: string) => programs.find((p) => p.id === id)?.name ?? id;
  const lines = [`# Investment committee memo: ${r.title}`, "", `Recommended: **${name(r.recommended)}** · confidence ${r.confidence} · approved by ${approvedBy} at ${at}`, "", "## Ranking (adjusted IRR)", "", "| # | Program | Floors | Units | Total cost | NOI | IRR submitted | IRR adjusted | YoC adjusted |", "|---|---|---|---|---|---|---|---|---|"];
  for (const k of r.ranking) { const p = programs.find((x) => x.id === k.programId), pf = proformas.find((x) => x.programId === k.programId); lines.push(`| ${k.rank} | ${name(k.programId)} | ${p?.floors ?? ""} | ${p?.units ?? ""} | ${pf ? money(pf.totalCost) : ""} | ${pf ? money(pf.stabilizedNoi) : ""} | ${pct(k.irr)} | ${pct(k.adjustedIrr)} | ${pct(k.adjustedYoc, 2)} |`); }
  lines.push("", "## Rationale", ...r.rationale.map((x) => `- ${x}`), "", "## Assumptions and the committee's verdict");
  for (const a of r.assumptions) { const c = challenges.find((x) => x.assumptionId === a.id); lines.push(`- ${a.text} **${c?.verdict ?? "unreviewed"}**${c && c.verdict !== "supported" ? ` — ${c.reason}. Requested: ${c.request}` : ""}`); }
  if (r.conditions.length) lines.push("", "## Conditions", ...r.conditions.map((c, k) => `${k + 1}. ${c}`));
  if (r.risks.length) lines.push("", "## Risks", ...r.risks.map((x) => `- ${x}`));
  lines.push("", "_Synthetic parcel, market and rules generated by ATLAS; no real place, person, price or regulation is involved._");
  return lines.join("\n");
}
