// Synthetic data generator: writes data/fixtures/{city,provenance,cost-baseline}.json. Deterministic for a seed.
// The cost baseline is the invocation ledger of one clean run (analysis + committee) on the demo parcel; the token/cost
// regression test compares against it.
import { mkdirSync, writeFileSync } from "node:fs";
import { analyze, convene, generateCity, CITY_VERSION, WORKFLOW_VERSION } from "../../packages/domain/src/index.ts";
import { summarize } from "../../packages/agents/src/index.ts";

const seed = Number(process.env.SEED ?? 11);
const out = new URL("../fixtures/", import.meta.url);
mkdirSync(out, { recursive: true });
const city = generateCity(seed);
writeFileSync(new URL("city.json", out), JSON.stringify(city));
let t = 0;
const a = await analyze(city, city.demoParcelId, { runId: "baseline-run-0001", latencyScale: 0, now: () => (t += 1000) });
const c = await convene(city, a, { runId: "baseline-run-0001", latencyScale: 0, now: () => (t += 1000) });
const inv = [...a.invocations, ...c.invocations];
const summary = summarize(inv);
const flagged = c.challenges.filter((x) => x.verdict !== "supported");
writeFileSync(new URL("cost-baseline.json", out), JSON.stringify({ workflow: WORKFLOW_VERSION, city: CITY_VERSION, seed, totalCostUsd: summary.totalCostUsd, byAgent: summary.byAgent.map((x) => ({ agent: x.agent, model: x.model, calls: x.calls, inputTokens: x.inputTokens, outputTokens: x.outputTokens, costUsd: x.costUsd })), escalations: summary.escalations, rawInputTokens: a.rawInputTokens, committeeInputTokens: c.committeeInputTokens, findings: a.findings.length, programs: a.programs.length, rejected: a.rejected.length, assumptions: c.recommendation.assumptions.length, unsupported: flagged.filter((x) => x.verdict === "unsupported").length, weak: flagged.filter((x) => x.verdict === "weak").length, recommended: c.recommendation.recommended, ranking: c.recommendation.ranking }, null, 1));
writeFileSync(new URL("provenance.json", out), JSON.stringify({
  generated: new Date().toISOString(), seed, city: CITY_VERSION, workflow: WORKFLOW_VERSION,
  note: "Everything in city.json is synthetic: the city, parcels, owners, zoning text, comps, hazards, transit and prices are invented; the coordinates are in the Pacific Ocean on purpose. No model is called: agents are deterministic analyzers charged simulated tokens at the configured price table.",
  counts: { parcels: city.parcels.length, zoningRules: city.zoningRules.length, comps: city.comps.length, hazards: city.hazards.length, transit: city.transit.length, amenities: city.amenities.length, roads: city.roads.length },
}, null, 1));
console.log(JSON.stringify({ msg: "generated", parcels: city.parcels.length, demo: city.demoParcelId, findings: a.findings.length, programs: a.programs.map((p) => [p.id, p.floors, p.units]), proformas: a.proformas.map((p) => [p.programId, p.irr, p.yieldOnCost]), recommended: c.recommendation.recommended, flagged: flagged.map((x) => [x.assumptionId, x.verdict]), costUsd: summary.totalCostUsd, escalations: summary.escalations, committeeTokens: c.committeeInputTokens, rawTokens: a.rawInputTokens }));
