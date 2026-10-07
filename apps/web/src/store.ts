// Application state (the source of truth). The scene reads from here; nothing in the scene writes business state except
// through these actions.
import { useSyncExternalStore } from "react";
import { proFormaCore, type AnalysisResult, type Challenge, type City, type Envelope, type Parcel, type ProForma, type Program, type Recommendation, type WorkflowProgress } from "@atlas/domain";
import type { Fault, Finding, Invocation, RuntimeEvent } from "@atlas/agents";
import { next, type JourneyEvent, type View } from "./journey.ts";
import { makeProvider, withRetry, type Approval, type DataProvider } from "./provider.ts";

export interface AgentState { name: string; model: "haiku" | "sonnet" | "opus"; status: "idle" | "running" | "retrying" | "escalated" | "done" | "failed" | "cache"; attempt: number; message?: string; invocation?: Invocation; escalatedFrom?: "haiku" | "sonnet" | "opus" }
export type Stage = WorkflowProgress["stage"] | "idle";

export interface AppState {
  view: View;
  city: City | null;
  byId: Map<string, Parcel>;
  load: { status: "idle" | "loading" | "ready" | "error"; message?: string };
  feed: { status: "ok" | "down" | "retrying" | "recovered"; attempt: number; waitMs: number; lastGood: number | null; message?: string };
  stage: Stage;
  stageLog: { stage: Stage; message: string; at: number }[];
  agents: Record<string, AgentState>;
  selected: string | null;               // parcel id
  district: string | null;               // list filter
  query: string;
  analysis: AnalysisResult | null;
  recommendation: Recommendation | null;
  challenges: Challenge[];
  findings: Finding[];
  programs: Program[];
  proformas: ProForma[];
  envelope: Envelope | null;
  activeProgram: string | null;          // the massing the scene morphs to
  what: [number, number];                // what-if: rent change, hard-cost change (fractions)
  invocations: Invocation[];
  runs: Invocation[][];                  // every run this session, for the cost dashboard
  approval: Approval | null;
  runError: string | null;
  layers: { sun: boolean; traffic: boolean; access: boolean };
  sunHour: number;                       // 6..20 local solar time
  selectedFinding: string | null;
  panel: "agents" | "costs" | null;
  listView: boolean;
  reduced: boolean;
  motionPaused: boolean;
  hud: boolean;
  palette: boolean;
  approveOpen: boolean;
  help: boolean;
  stress: boolean;
  faults: Fault[];
  webgl: "ok" | "lost" | "unsupported";
  announce: string;
}

const initial: AppState = {
  view: "intro0", city: null, byId: new Map(), load: { status: "idle" }, feed: { status: "ok", attempt: 0, waitMs: 0, lastGood: null },
  stage: "idle", stageLog: [], agents: {}, selected: null, district: null, query: "", analysis: null, recommendation: null, challenges: [], findings: [], programs: [], proformas: [], envelope: null,
  activeProgram: null, what: [0, 0], invocations: [], runs: [], approval: null, runError: null, layers: { sun: false, traffic: false, access: false }, sunHour: 15, selectedFinding: null, panel: null,
  listView: false, reduced: false, motionPaused: false, hud: false, palette: false, approveOpen: false, help: false, stress: false, faults: [], webgl: "ok", announce: "",
};

let state: AppState = initial;
const subs = new Set<() => void>();
export const get = () => state;
export function set(patch: Partial<AppState> | ((s: AppState) => Partial<AppState>)) {
  state = { ...state, ...(typeof patch === "function" ? patch(state) : patch) };
  for (const s of subs) s();
}
export function useApp<T>(sel: (s: AppState) => T): T {
  return useSyncExternalStore((cb) => { subs.add(cb); return () => subs.delete(cb); }, () => sel(state), () => sel(initial));
}
export const provider: DataProvider = makeProvider();
export function send(e: JourneyEvent) { set((s) => ({ view: next(s.view, e) })); }
export const say = (announce: string) => set({ announce });

export const AGENT_ORDER = ["parcel-agent", "mobility-agent", "zoning-agent", "market-agent", "environment-agent", "design-scenario-agent", "financial-agent", "investment-committee-agent"] as const;
const DEFAULT_MODEL: Record<string, AgentState["model"]> = { "parcel-agent": "haiku", "mobility-agent": "haiku", "zoning-agent": "sonnet", "market-agent": "sonnet", "environment-agent": "sonnet", "design-scenario-agent": "sonnet", "financial-agent": "sonnet", "investment-committee-agent": "opus" };
const idleAgents = () => Object.fromEntries(AGENT_ORDER.map((n) => [n, { name: n, model: DEFAULT_MODEL[n], status: "idle", attempt: 0 } as AgentState]));

/** Pro forma metrics for a program under the what-if sliders (the same deterministic arithmetic the financial agent used). */
export function metricsFor(s: Pick<AppState, "programs" | "proformas" | "what" | "analysis" | "recommendation">, programId: string) {
  const pf = s.proformas.find((p) => p.programId === programId), prog = s.programs.find((p) => p.id === programId);
  if (!pf || !prog || !s.analysis) return null;
  const [r, c] = s.what;
  const a = { ...pf.assumptions, resRentPsf: pf.assumptions.resRentPsf * (1 + r), retailRentPsf: pf.assumptions.retailRentPsf * (1 + r), hardCostResPsf: pf.assumptions.hardCostResPsf * (1 + c), hardCostRetailPsf: pf.assumptions.hardCostRetailPsf * (1 + c) };
  const core = proFormaCore(a, prog, s.analysis.envelope.lotSqft);
  const adj = s.recommendation?.ranking.find((k) => k.programId === programId);
  return { irr: core.irr, yoc: core.yoc, noi: core.noi, totalCost: core.totalCost, units: prog.units, adjustedIrr: adj?.adjustedIrr ?? null, adjustedYoc: adj?.adjustedYoc ?? null };
}

/** Load (or reload) the city through the provider, retrying with backoff when the data store is down. */
export async function loadCity() {
  const first = state.city === null;
  set({ load: { status: "loading" } });
  try {
    const city = await withRetry(() => provider.loadCity(), (attempt, ms, err) => {
      set((s) => ({ feed: { ...s.feed, status: "retrying", attempt, waitMs: ms, message: err.message } }));
      say(`City data store unavailable. Retrying in ${Math.round(ms / 1000)} seconds.`);
    }, first ? 6 : 8);
    const recovered = state.feed.status === "retrying" || state.feed.status === "down";
    set({ city, byId: new Map(city.parcels.map((p) => [p.id, p])), load: { status: "ready" }, feed: { status: recovered ? "recovered" : "ok", attempt: 0, waitMs: 0, lastGood: Date.now() }, agents: state.analysis ? state.agents : idleAgents() });
    if (recovered) say(`City data recovered: ${city.parcels.length.toLocaleString("en-US")} parcels refreshed.`);
  } catch (e) {
    set((s) => ({ load: { status: s.city ? "ready" : "error", message: (e as Error).message }, feed: { ...s.feed, status: "down", message: (e as Error).message } }));
    say("City data store is down. Showing the last good city.");
  }
}

function onAgent(e: RuntimeEvent) {
  set((s) => {
    const a = { ...(s.agents[e.agent] ?? { name: e.agent, model: e.model, status: "idle", attempt: 0 }) } as AgentState;
    a.model = e.model; a.attempt = e.attempt; a.message = e.message;
    if (e.type === "start") a.status = "running";
    if (e.type === "retry") a.status = "retrying";
    if (e.type === "escalate") { a.status = "escalated"; a.escalatedFrom = s.agents[e.agent]?.model; a.model = e.model; }
    if (e.type === "done") { a.status = "done"; a.invocation = e.invocation; }
    if (e.type === "failed") { a.status = "failed"; a.invocation = e.invocation; }
    if (e.type === "cache") { a.status = "cache"; a.invocation = e.invocation; }
    return { agents: { ...s.agents, [e.agent]: a } };
  });
}
const onProgress = (p: WorkflowProgress) => {
  set((s) => ({ stage: p.stage === "done" ? s.stage : p.stage, stageLog: p.agent ? s.stageLog : [...s.stageLog, { stage: p.stage, message: p.message, at: Date.now() }] }));
  if (p.agent) onAgent(p.agent);
};

function clearResults() { return { analysis: null, recommendation: null, challenges: [], findings: [], programs: [], proformas: [], envelope: null, activeProgram: null, invocations: [], approval: null, runError: null, selectedFinding: null, what: [0, 0] as [number, number], stage: "idle" as Stage, stageLog: [], agents: idleAgents() }; }

export function selectParcel(id: string | null) {
  if (!id) { set({ selected: null, ...clearResults() }); send({ type: "DESELECT" }); say("Parcel deselected."); return; }
  const p = state.byId.get(id) ?? [...state.byId.values()].find((x) => x.id.startsWith(id));
  if (!p) return;
  if (p.id === state.selected && state.analysis) return;
  set({ selected: p.id, ...clearResults() });
  send({ type: "SELECT" });
  say(`Selected ${p.address}, parcel ${p.number}, ${p.district}, ${p.areaSqft.toLocaleString("en-US")} square feet.`);
}

/** The whole workflow: parallel due diligence -> deterministic envelope -> programs -> pro formas -> investment committee. */
export async function runAnalysis() {
  if (!state.city || !state.selected || (state.stage !== "idle" && state.stage !== "done")) return;
  const parcel = state.byId.get(state.selected)!;
  send({ type: "RUN" });
  set({ ...clearResults(), stage: "select", selected: parcel.id });
  say(`Analysis started for ${parcel.address}: five due-diligence agents in parallel, then the envelope, programs, pro formas and the investment committee.`);
  try {
    const a = await provider.analyze(parcel.id, state.faults, onProgress);
    const first = a.programs.find((p) => p.id === "mixed-use") ?? a.programs[0];
    set({ analysis: a, findings: a.findings, programs: a.programs, proformas: a.proformas, envelope: a.envelope, activeProgram: first?.id ?? null, invocations: a.invocations, stage: "committee" });
    say(`Due diligence complete${a.status === "partial" ? " (partial)" : ""}: ${a.findings.length} findings, ${a.programs.length} feasible programs costed. Convening the investment committee.`);
    const c = await provider.convene(a, state.faults, onProgress);
    const inv = [...a.invocations, ...c.invocations];
    set((s) => ({ recommendation: c.recommendation, challenges: c.challenges, invocations: inv, runs: [...s.runs, inv], activeProgram: c.recommendation.recommended !== "none" ? c.recommendation.recommended : s.activeProgram, stage: "done" }));
    send({ type: "DONE" });
    const flagged = c.challenges.filter((x) => x.verdict !== "supported").length;
    say(`Committee recommends ${c.recommendation.title}. ${flagged} of ${c.challenges.length} assumptions flagged.`);
  } catch (e) {
    set({ runError: (e as Error).message, stage: "idle" });
    send({ type: "RESET" });
    say(`Analysis failed: ${(e as Error).message}`);
  }
}

export function selectProgram(id: string | null) {
  if (id && !state.programs.some((p) => p.id === id)) return;
  set({ activeProgram: id });
  const p = state.programs.find((x) => x.id === id);
  if (p) say(`${p.name}: ${p.floors} floors, ${p.units} units.`);
}
export function selectFinding(id: string | null) {
  if (!id) { set({ selectedFinding: null }); return; }
  const f = state.findings.find((x) => x.id === id || x.id.startsWith(id));
  if (!f) return;
  set({ selectedFinding: f.id });
  say(`${f.type.replace(/_/g, " ")}, confidence ${Math.round(f.confidence * 100)} percent: ${f.summary}`);
}
export function setLayer(k: keyof AppState["layers"], on: boolean) { set((s) => ({ layers: { ...s.layers, [k]: on } })); say(`${k} layer ${on ? "on" : "off"}.`); }
export function setSun(h: number) { set({ sunHour: Math.max(6, Math.min(20, h)) }); }
export function setWhat(rent: number, cost: number) { set({ what: [Math.max(-0.3, Math.min(0.3, rent)), Math.max(-0.3, Math.min(0.3, cost))] }); }

export async function approve(note: string, acceptFlagged: boolean) {
  if (!state.analysis || !state.recommendation) return;
  const unsupported = state.challenges.filter((c) => c.verdict === "unsupported");
  if (unsupported.length && !acceptFlagged) throw new Error(`${unsupported.length} assumption${unsupported.length > 1 ? "s are" : " is"} unsupported; acknowledge to approve with them flagged`);
  const a = await provider.approve(state.analysis, state.recommendation, state.challenges, note, acceptFlagged);
  set({ approval: a, approveOpen: false });
  send({ type: "APPROVE" });
  say(`Recommendation approved by ${a.approvedBy}. Investment committee memo exported, ${a.memoMarkdown.split("\n").length} lines.`);
}

export function setFault(kind: "rate-limit-storm" | "market-outage" | "opus-timeout" | null) {
  if (kind === "rate-limit-storm") set({ faults: [{ code: "rate_limited", model: "haiku", remaining: 2 }, { code: "rate_limited", model: "sonnet", remaining: 3 }] });
  else if (kind === "market-outage") set({ faults: [{ code: "provider_error", agent: "market-agent", remaining: 20 }] });
  else if (kind === "opus-timeout") set({ faults: [{ code: "timeout", model: "opus", remaining: 1 }] });
  else set({ faults: [] });
}
export function setStress(on: boolean) { set({ stress: on }); }
