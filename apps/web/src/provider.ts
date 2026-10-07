// Data providers. The public sandbox uses StaticProvider (bundled synthetic city, workflow in a Web Worker); the Docker stack
// builds the web app with NEXT_PUBLIC_API_URL and uses ApiProvider (the real API runs the workflow on PostGIS, persists it, and
// streams progress over a WebSocket). Both can be told to fail (the "city data outage" scenario) so the recovery path is
// demonstrable without breaking anything real.
import type { AnalysisResult, Challenge, City, CommitteeResult, Recommendation, WorkflowProgress } from "@atlas/domain";
import { memoMarkdown } from "@atlas/domain";
import type { Fault, Finding } from "@atlas/agents";
import { traceparent } from "@atlas/telemetry";
import { AtlasClient } from "@atlas/sdk";
import { AnalysisClient } from "./worker/client.ts";

export class FeedError extends Error { status: number; constructor(status: number, msg: string) { super(msg); this.status = status; } }
export interface Approval { approvedBy: string; at: string; memoMarkdown: string; memoHash: string; mode: "simulated" | "api" }

export interface DataProvider {
  readonly kind: "static" | "api";
  feedDown: boolean;
  loadCity(): Promise<City>;
  analyze(parcelId: string, faults: Fault[], onProgress: (p: WorkflowProgress) => void): Promise<AnalysisResult>;
  convene(analysis: AnalysisResult, faults: Fault[], onProgress: (p: WorkflowProgress) => void): Promise<CommitteeResult>;
  approve(analysis: AnalysisResult, rec: Recommendation, challenges: Challenge[], note: string, acceptFlagged: boolean): Promise<Approval>;
}

const base = process.env.NEXT_PUBLIC_BASE_PATH ?? "";
async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
  const r = await fetch(url, { ...init, headers: { traceparent: traceparent(), ...(init?.headers ?? {}) } });
  if (!r.ok) { let msg = `${r.status} ${r.statusText}`; try { const b = await r.json(); msg = b?.error?.message ?? msg; } catch { /* not json */ } throw new FeedError(r.status, msg); }
  return r.json() as Promise<T>;
}
const hex8 = () => Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => b.toString(16).padStart(2, "0")).join("");
const sha256 = async (s: string) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))), (b) => b.toString(16).padStart(2, "0")).join("");

export class StaticProvider implements DataProvider {
  readonly kind = "static" as const;
  feedDown = false;
  worker: AnalysisClient | null = null;
  async loadCity() {
    if (this.feedDown) { await new Promise((r) => setTimeout(r, 400)); throw new FeedError(503, "city data store unavailable (simulated outage)"); }
    const city = await getJson<City>(`${base}/data/city.json`);
    this.worker?.terminate();
    this.worker = new AnalysisClient({ type: "init", city });
    await this.worker.ready;
    return city;
  }
  async analyze(parcelId: string, faults: Fault[], onProgress: (p: WorkflowProgress) => void) {
    if (!this.worker) throw new Error("city not loaded");
    return (await this.worker.analyze({ runId: `sandbox-${hex8()}-${hex8()}`, parcelId, faults, latencyScale: 0.6 }, onProgress)).result;
  }
  async convene(analysis: AnalysisResult, faults: Fault[], onProgress: (p: WorkflowProgress) => void) {
    if (!this.worker) throw new Error("city not loaded");
    return (await this.worker.convene({ runId: analysis.runId, analysis, faults, latencyScale: 0.6 }, onProgress)).result;
  }
  async approve(analysis: AnalysisResult, rec: Recommendation, challenges: Challenge[], note: string) {
    const at = new Date().toISOString();
    const md = memoMarkdown(rec, challenges, analysis.programs, analysis.proformas, "sandbox-analyst", at) + (note ? `\n\nNote: ${note}\n` : "");
    return { approvedBy: "sandbox-analyst", at, memoMarkdown: md, memoHash: await sha256(md), mode: "simulated" as const };
  }
}

export class ApiProvider implements DataProvider {
  readonly kind = "api" as const;
  feedDown = false;
  private client: AtlasClient;
  private analysisId: string | null = null;
  private parcelId: string | null = null;
  constructor(url: string, token: string) { this.client = new AtlasClient(url, token); }
  loadCity() { return this.client.city(this.feedDown); }
  async analyze(parcelId: string, faults: Fault[], onProgress: (p: WorkflowProgress) => void) {
    this.parcelId = parcelId;
    const stop = this.client.stream(parcelId, (m) => { const x = m as { type: string } & WorkflowProgress; if (x.type === "progress") onProgress({ stage: x.stage, message: x.message, agent: x.agent }); });
    try {
      const r = await this.client.analyze(parcelId, { faults });
      this.analysisId = r.analysisId;
      const [a, f] = await Promise.all([this.client.analysis(r.analysisId), this.client.findings(r.analysisId)]);
      const findings: Finding[] = f.items.map((x) => ({ id: String(x.findingKey), type: String(x.type), summary: String(x.summary), confidence: Number(x.confidence), evidence: x.evidence as string[], entities: (x.entities ?? []) as string[], data: (x.data ?? {}) as Record<string, unknown> }));
      return { runId: r.runId, status: r.status, parcelId, agents: {} as AnalysisResult["agents"], findings, envelope: r.envelope, programs: r.scenarios.map(({ proforma: _p, ...p }) => p), rejected: [], proformas: r.scenarios.flatMap((s) => (s.proforma ? [s.proforma] : [])), assumptions: a.assumptions!, invocations: r.invocations, rawInputTokens: r.rawInputTokens, ms: r.ms } as AnalysisResult;
    } finally { stop(); }
  }
  async convene(_a: AnalysisResult, faults: Fault[], onProgress: (p: WorkflowProgress) => void) {
    if (!this.analysisId || !this.parcelId) throw new Error("no analysis");
    const stop = this.client.stream(this.parcelId, (m) => { const x = m as { type: string } & WorkflowProgress; if (x.type === "progress") onProgress({ stage: x.stage, message: x.message, agent: x.agent }); });
    try { const r = await this.client.convene(this.analysisId, faults); return { recommendation: r.recommendation, challenges: r.challenges, invocations: r.invocations, committeeInputTokens: r.committeeInputTokens, ms: r.ms } as CommitteeResult; } finally { stop(); }
  }
  async approve(_a: AnalysisResult, _r: Recommendation, _c: Challenge[], note: string, acceptFlagged: boolean) {
    if (!this.analysisId) throw new Error("no analysis");
    const r = await this.client.approve(this.analysisId, { note, acceptFlagged });
    return { ...r, mode: "api" as const };
  }
}

export function makeProvider(): DataProvider {
  const api = process.env.NEXT_PUBLIC_API_URL;
  return api ? new ApiProvider(api, process.env.NEXT_PUBLIC_DEMO_TOKEN ?? "meridian-analyst-demo") : new StaticProvider();
}

/** Retry with exponential backoff; reports each wait so the UI can show it. */
export async function withRetry<T>(fn: () => Promise<T>, onWait: (attempt: number, ms: number, err: Error) => void, max = 6): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try { return await fn(); } catch (e) {
      if (attempt >= max) throw e;
      const ms = Math.min(16000, 1000 * 2 ** (attempt - 1));
      onWait(attempt, ms, e as Error);
      await new Promise((r) => setTimeout(r, ms));
    }
  }
}
