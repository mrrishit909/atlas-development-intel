// The ATLAS application workflow (blueprint section 2), as code:
//   parcel selection -> five due-diligence agents in parallel (parcel, zoning, market, environment, mobility)
//   -> deterministic zoning envelope -> design-scenario agent -> three pro formas in parallel (financial agent)
//   -> investment committee (opus, compact findings only) -> human approval.
// `analyze()` runs through the pro formas; `convene()` is the committee step. Both run unchanged in a Web Worker (public
// sandbox) and in the API (persisted, audited).
import { Runtime, tokens, type AgentResult, type AgentSpec, type Fault, type Finding, type Invocation, type RuntimeEvent } from "@atlas/agents";
import { analyzeMarket, assessEnvironment, buildProForma, centroid, designPrograms, envelopeFromFindings, interpretZoning, mobility, parcelFacts, type DesignInput, type EnvironmentInput, type FinanceInput, type MarketInput, type MobilityInput, type ParcelInput, type ZoningInput } from "./analysis.ts";
import { DEFAULT_ASSUMPTIONS } from "./calculators.ts";
import { deliberate as committee, type CommitteeInput } from "./synthesis.ts";
import type { Assumptions, Challenge, City, Envelope, Parcel, ProForma, Program, Recommendation } from "./types.ts";

export const WORKFLOW_VERSION = "analyze-v1";

const spec = <I>(name: string, model: AgentSpec<I>["model"], effort: AgentSpec<I>["effort"], description: string, run: AgentSpec<I>["run"], extra: Partial<AgentSpec<I>> = {}): AgentSpec<I> => ({ name, model, effort, promptVersion: "v1", description, minConfidence: 0.6, maxAttempts: 2, deadlineMs: model === "opus" ? 40_000 : 20_000, run, ...extra });
const out = (r: { findings: Finding[]; confidence: number; assumptions: string[]; warnings: string[] }) => ({ status: r.findings.length ? ("success" as const) : ("partial" as const), confidence: r.confidence, findings: r.findings, assumptions: r.assumptions, warnings: r.warnings });

export const AGENTS = {
  parcel: spec<ParcelInput>("parcel-agent", "haiku", "low", "Collect parcel facts, title metadata and geometry.", (i) => out(parcelFacts(i)), { minConfidence: 0.5 }),
  zoning: spec<ZoningInput>("zoning-agent", "sonnet", "medium", "Interpret zoning text into structured constraints with citations and uncertainty.", (i, ctx) => out(interpretZoning({ ...i, deep: ctx.model === "opus" })), {
    // escalation sends only the unresolved rule and the parcel's overlay record, not the district's whole text
    compact: (i, prev) => { const weak = new Set(prev.findings.filter((f) => f.confidence < 0.6).flatMap((f) => f.evidence)); return { ...i, rules: i.rules.filter((r) => weak.has(r.id)), parcel: { ...i.parcel, overlays: i.parcel.overlays ?? [] } }; },
  }),
  market: spec<MarketInput>("market-agent", "sonnet", "medium", "Analyze supply, demand, rents, absorption and comparable projects.", (i) => out(analyzeMarket(i))),
  environment: spec<EnvironmentInput>("environment-agent", "sonnet", "medium", "Assess flood, heat, contamination and resilience constraints.", (i) => out(assessEnvironment(i))),
  mobility: spec<MobilityInput>("mobility-agent", "haiku", "low", "Calculate transit, road and amenity accessibility features.", (i) => out(mobility(i)), { minConfidence: 0.5 }),
  design: spec<DesignInput>("design-scenario-agent", "sonnet", "medium", "Generate feasible development programs constrained by the zoning envelope.", (i) => out(designPrograms(i))),
  financial: spec<FinanceInput>("financial-agent", "sonnet", "medium", "Build a deterministic pro forma from structured assumptions.", (i) => out(buildProForma(i))),
  committee: spec<CommitteeInput>("investment-committee-agent", "opus", "high", "Compare scenarios, challenge assumptions and produce a recommendation.", (i) => { const r = committee(i); return { status: "success", confidence: r.confidence, findings: [{ id: "recommendation", type: "recommendation", summary: r.recommendation.title, confidence: r.confidence, evidence: [...new Set(i.findings.flatMap((f) => f.evidence))], entities: [i.parcel.id, ...i.programs.map((p) => p.id)], data: { recommendation: r.recommendation, challenges: r.challenges } as unknown as Record<string, unknown> }], assumptions: r.assumptions, warnings: r.challenges.filter((c) => c.verdict !== "supported").map((c) => `${c.assumptionId} ${c.verdict}`) }; }, { minConfidence: 0 }),
};
export const AGENT_NAMES = ["parcel-agent", "zoning-agent", "market-agent", "environment-agent", "mobility-agent", "design-scenario-agent", "financial-agent", "investment-committee-agent"] as const;

export type Stage = "select" | "collect" | "envelope" | "programs" | "proforma" | "committee" | "done";
export interface WorkflowProgress { stage: Stage; message: string; agent?: RuntimeEvent }
export interface RunOptions { runId: string; tenant?: string; latencyScale?: number; faults?: Fault[]; cache?: Map<string, AgentResult>; onProgress?: (p: WorkflowProgress) => void; now?: () => number; assumptions?: Partial<Assumptions> }

export interface AnalysisResult {
  runId: string; status: "complete" | "partial";
  parcelId: string;
  agents: Record<"parcel" | "zoning" | "market" | "environment" | "mobility", AgentResult | { error: string }>;
  findings: Finding[];
  envelope: Envelope;
  programs: Program[];
  rejected: Program[];
  proformas: ProForma[];
  assumptions: Assumptions;
  invocations: Invocation[];
  rawInputTokens: number;
  ms: number;
}
export interface CommitteeResult { recommendation: Recommendation; challenges: Challenge[]; invocations: Invocation[]; committeeInputTokens: number; ms: number }

/** The slices of the city each agent receives (deterministic selection: the "raw" volume the cheap and mid tiers see). */
export function slices(city: City, parcel: Parcel) {
  const c = centroid(parcel);
  const near = <T extends { x: number; y: number }>(xs: T[], r: number) => xs.filter((x) => Math.hypot(x.x - c.x, x.y - c.y) <= r);
  const neighbors = city.parcels.filter((p) => p.id !== parcel.id && Math.hypot(centroid(p).x - c.x, centroid(p).y - c.y) <= 300).map((p) => ({ id: p.id, district: p.district, currentUse: p.currentUse, existingHeightFt: p.existingHeightFt, areaSqft: p.areaSqft }));
  const submarket = city.submarkets.find((s) => s.id === parcel.submarket)!;
  return {
    parcel: { parcel, neighbors } as ParcelInput,
    zoning: { district: parcel.district, rules: city.zoningRules.filter((r) => r.district === parcel.district), parcel: { id: parcel.id, corner: parcel.local.corner, arterialFrontage: false } } as ZoningInput,
    market: { submarket, comps: city.comps.filter((x) => x.submarket === parcel.submarket) } as MarketInput,
    environment: { parcel: { id: parcel.id, floodZone: parcel.floodZone, heat: parcel.heat, centroid: c, footprintM2: parcel.local.w * parcel.local.h }, hazards: near(city.hazards, 600) } as EnvironmentInput,
    mobility: { parcel: { id: parcel.id, centroid: c, local: parcel.local }, transit: near(city.transit, 1200), amenities: near(city.amenities, 900), roads: city.roads } as MobilityInput,
  };
}

export async function analyze(city: City, parcelId: string, opts: RunOptions): Promise<AnalysisResult> {
  const t0 = (opts.now ?? Date.now)();
  const progress = opts.onProgress ?? (() => {});
  const parcel = city.parcels.find((p) => p.id === parcelId || p.id.startsWith(parcelId));
  if (!parcel) throw new Error(`no parcel ${parcelId}`);
  const rt = new Runtime({ workflow: WORKFLOW_VERSION, runId: opts.runId, tenant: opts.tenant, latencyScale: opts.latencyScale, faults: opts.faults, cache: opts.cache, now: opts.now, onEvent: (e) => progress({ stage: stageOf(e.agent), message: e.message ?? `${e.agent} ${e.type} on ${e.model}`, agent: e }) });
  const S = slices(city, parcel);
  const rawInputTokens = tokens(S);
  progress({ stage: "select", message: `${parcel.address} (${parcel.district}, ${parcel.areaSqft.toLocaleString("en-US")} sf): ${rawInputTokens.toLocaleString("en-US")} tokens of parcel, rule, comp, hazard and network inputs` });
  // 1. five due-diligence agents in parallel on their own slices; a failed one leaves the run partial
  progress({ stage: "collect", message: "five due-diligence agents in parallel" });
  // the mobility agent is the one that knows the frontage class; zoning needs it for the ground-floor rule, so it runs first on the cheap tier
  const mob = await rt.invoke(AGENTS.mobility, S.mobility).catch((e: Error) => ({ error: e.message }));
  const arterial = "findings" in mob ? !!mob.findings.find((f) => f.type === "road_access")?.data.arterialFrontage : false;
  const settled = await Promise.allSettled([
    rt.invoke(AGENTS.parcel, S.parcel),
    rt.invoke(AGENTS.zoning, { ...S.zoning, parcel: { ...S.zoning.parcel, arterialFrontage: arterial, overlays: parcel.overlays } }),
    rt.invoke(AGENTS.market, S.market),
    rt.invoke(AGENTS.environment, S.environment),
  ]);
  const names = ["parcel", "zoning", "market", "environment"] as const;
  const agents = { ...Object.fromEntries(names.map((n, i) => [n, settled[i].status === "fulfilled" ? settled[i].value : { error: (settled[i] as PromiseRejectedResult).reason?.message ?? "failed" }])), mobility: mob } as AnalysisResult["agents"];
  const ok = Object.values(agents).filter((a): a is AgentResult => "findings" in a);
  const findings = ok.flatMap((a) => a.findings);
  if (!("findings" in agents.zoning)) throw new Error(`zoning agent failed on every tier: ${agents.zoning.error}`);
  // 2. deterministic envelope from the zoning findings (parking reduction if the mobility agent found frequent transit)
  const transitReduction = !!findings.find((f) => f.type === "transit_access")?.data.parkingReductionEligible;
  const envelope = envelopeFromFindings(parcel, agents.zoning.findings, transitReduction);
  progress({ stage: "envelope", message: `envelope: ${envelope.footprintSqft.toLocaleString("en-US")} sf footprint, ${envelope.maxHeightFt}${envelope.bonusHeightFt ? `+${envelope.bonusHeightFt}` : ""} ft, FAR ${envelope.maxFar}, ${envelope.maxGfaSqft.toLocaleString("en-US")} sf max GFA (${envelope.citations.length} citations)` });
  // 3. programs (sonnet) inside the envelope
  progress({ stage: "programs", message: "design-scenario-agent: feasible programs" });
  const des = await rt.invoke(AGENTS.design, { parcel: { id: parcel.id, local: parcel.local, areaSqft: parcel.areaSqft }, envelope, arterialFrontage: arterial, affordableShareForBonus: 0.1 });
  const programs = des.findings.filter((f) => f.type === "program_feasible").map((f) => designPrograms({ parcel: { id: parcel.id, local: parcel.local, areaSqft: parcel.areaSqft }, envelope, arterialFrontage: arterial, affordableShareForBonus: 0.1 }).programs.find((p) => p.id === f.data.programId)!);
  const rejected = designPrograms({ parcel: { id: parcel.id, local: parcel.local, areaSqft: parcel.areaSqft }, envelope, arterialFrontage: arterial, affordableShareForBonus: 0.1 }).rejected;
  // 4. pro formas in parallel (sonnet), assumptions from the market findings unless overridden
  const m = (t: string) => (findings.find((f) => f.type === t)?.data ?? {}) as Record<string, number>;
  const assumptions: Assumptions = { ...DEFAULT_ASSUMPTIONS, resRentPsf: m("res_rent").resRentPsf || DEFAULT_ASSUMPTIONS.resRentPsf, retailRentPsf: m("retail_rent").retailRentPsf || DEFAULT_ASSUMPTIONS.retailRentPsf, landValuePsf: m("land_value").landValuePsf || DEFAULT_ASSUMPTIONS.landValuePsf, rentGrowth: m("res_demand").rentGrowth || DEFAULT_ASSUMPTIONS.rentGrowth, exitCapRes: m("cap_rates").capRateRes || DEFAULT_ASSUMPTIONS.exitCapRes, exitCapRetail: m("cap_rates").capRateRetail || DEFAULT_ASSUMPTIONS.exitCapRetail, ...opts.assumptions };
  progress({ stage: "proforma", message: `financial-agent × ${programs.length} in parallel` });
  const pfs = await Promise.allSettled(programs.map((p) => rt.invoke(AGENTS.financial, { program: { id: p.id, name: p.name, gfaSqft: p.gfaSqft, resGfaSqft: p.resGfaSqft, retailGfaSqft: p.retailGfaSqft, units: p.units, affordableUnits: p.affordableUnits, parkingStalls: p.parkingStalls, footprintSqft: p.footprintSqft }, lotSqft: parcel.areaSqft, assumptions })));
  const proformas = pfs.filter((s): s is PromiseFulfilledResult<AgentResult> => s.status === "fulfilled").map((s) => s.value.findings[0].data as unknown as ProForma);
  const status = ok.length === 5 && proformas.length === programs.length ? "complete" : "partial";
  progress({ stage: "done", message: status === "complete" ? `${programs.length} programs costed; convene the committee` : `partial: ${5 - ok.length} agent(s) and ${programs.length - proformas.length} pro forma(s) failed; the committee can still convene on what returned` });
  return { runId: opts.runId, status, parcelId: parcel.id, agents, findings: [...findings, ...des.findings, ...pfs.flatMap((s) => (s.status === "fulfilled" ? s.value.findings : []))], envelope, programs, rejected, proformas, assumptions, invocations: rt.invocations, rawInputTokens, ms: (opts.now ?? Date.now)() - t0 };
}

/** The committee step (opus): compact findings and totals only; never comps, rule text or hazard records. */
export async function convene(city: Pick<City, "parcels">, a: AnalysisResult, opts: RunOptions): Promise<CommitteeResult> {
  const t0 = (opts.now ?? Date.now)();
  const progress = opts.onProgress ?? (() => {});
  const parcel = city.parcels.find((p) => p.id === a.parcelId)!;
  const rt = new Runtime({ workflow: WORKFLOW_VERSION, runId: opts.runId, tenant: opts.tenant, latencyScale: opts.latencyScale, faults: opts.faults, cache: opts.cache, now: opts.now, onEvent: (e) => progress({ stage: "committee", message: e.message ?? `${e.agent} ${e.type} on ${e.model}`, agent: e }) });
  const compactFindings = a.findings.filter((f) => !["pro_forma", "program_feasible", "program_rejected"].includes(f.type)).map((f) => ({ ...f, summary: f.summary.slice(0, 200) }));
  const input: CommitteeInput = {
    parcel: { id: parcel.id, address: parcel.address, district: parcel.district, floodZone: parcel.floodZone, lotSqft: parcel.areaSqft },
    programs: a.programs.filter((p) => a.proformas.some((pf) => pf.programId === p.id)).map((p) => ({ id: p.id, name: p.name, kind: p.kind, floors: p.floors, heightFt: p.heightFt, units: p.units, affordableUnits: p.affordableUnits, gfaSqft: p.gfaSqft, resGfaSqft: p.resGfaSqft, retailGfaSqft: p.retailGfaSqft, parkingStalls: p.parkingStalls, footprintSqft: p.footprintSqft })),
    proformas: a.proformas.map((pf) => ({ programId: pf.programId, totalCost: pf.totalCost, stabilizedNoi: pf.stabilizedNoi, yieldOnCost: pf.yieldOnCost, irr: pf.irr, npv: pf.npv, assumptions: pf.assumptions })),
    findings: compactFindings, warnings: Object.values(a.agents).flatMap((x) => ("warnings" in x ? x.warnings : [])),
  };
  const committeeInputTokens = tokens(input);
  progress({ stage: "committee", message: `investment-committee-agent on ${committeeInputTokens.toLocaleString("en-US")} tokens of structured findings (${Math.round((100 * committeeInputTokens) / a.rawInputTokens)}% of the raw inputs)` });
  const r = await rt.invoke(AGENTS.committee, input);
  const d = r.findings[0].data as unknown as { recommendation: Recommendation; challenges: Challenge[] };
  progress({ stage: "done", message: `${d.recommendation.title}; awaiting approval` });
  return { recommendation: d.recommendation, challenges: d.challenges, invocations: rt.invocations, committeeInputTokens, ms: (opts.now ?? Date.now)() - t0 };
}

const stageOf = (agent: string): Stage => agent === "design-scenario-agent" ? "programs" : agent === "financial-agent" ? "proforma" : agent === "investment-committee-agent" ? "committee" : "collect";
