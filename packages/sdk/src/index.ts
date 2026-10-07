// Typed client for the ATLAS API (shapes match docs/openapi.json). Adds the bearer token, a W3C traceparent per call, an
// Idempotency-Key on every mutation, follows nextCursor pagination, and turns error bodies into ApiError.
import type { Assumptions, Challenge, City, Envelope, ProForma, Program, Recommendation } from "@atlas/domain";
import type { CostSummary, Fault, Invocation } from "@atlas/agents";

export class ApiError extends Error {
  status: number; code: string; traceId?: string;
  constructor(status: number, code: string, message: string, traceId?: string) { super(message); this.status = status; this.code = code; this.traceId = traceId; }
}
export interface ParcelSummary { id: string; parcelNumber: string; address: string; district: string; areaSqft: number; currentUse: string; floodZone: string; submarket: string; overlays: string[]; geometry?: { type: "Polygon"; coordinates: [number, number][][] } }
export interface Analysis { id: string; parcelId: string; status: "analyzing" | "costed" | "reviewed" | "approved"; workflowStatus: string | null; envelope: Envelope | null; assumptions: Assumptions | null; recommendation: Recommendation | null; review: Challenge[] | null; approval: { approvedBy: string; at: string; memoHash: string } | null; scenarios: (Program & { proforma: ProForma | null })[]; createdAt: string }
export interface AnalyzeResponse { analysisId: string; runId: string; status: "complete" | "partial"; findings: number; programs: number; rejected: { id: string; violations: string[] }[]; costUsd: number; escalations: CostSummary["escalations"]; rawInputTokens: number; envelope: Envelope; scenarios: (Program & { proforma: ProForma | null })[]; invocations: Invocation[]; ms: number }
export interface ConveneResponse { recommendation: Recommendation; challenges: Challenge[]; unsupported: number; weak: number; committeeInputTokens: number; costUsd: number; invocations: Invocation[]; ms: number }

const hex = (n: number) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => b.toString(16).padStart(2, "0")).join("");

export class AtlasClient {
  private base: string; private token?: string;
  constructor(base: string, token?: string) { this.base = base.replace(/\/$/, ""); this.token = token; }

  private async req<T>(method: string, path: string, body?: unknown, idempotencyKey?: string): Promise<T> {
    const headers: Record<string, string> = { traceparent: `00-${hex(16)}-${hex(8)}-01` };
    if (this.token) headers.authorization = `Bearer ${this.token}`;
    if (body !== undefined) headers["content-type"] = "application/json";
    if (method !== "GET") headers["idempotency-key"] = idempotencyKey ?? crypto.randomUUID();
    const r = await fetch(this.base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const j = r.status === 204 ? null : await r.json().catch(() => null);
    if (!r.ok) throw new ApiError(r.status, j?.error?.code ?? "http_error", j?.error?.message ?? r.statusText, j?.error?.traceId);
    return j as T;
  }
  city(simulateOutage = false) { return this.req<City>("GET", `/v1/city${simulateOutage ? "?simulate=outage" : ""}`); }
  parcels(q: { district?: string; bbox?: string; limit?: number; cursor?: string } = {}) { return this.req<{ items: ParcelSummary[]; nextCursor: string | null }>("GET", `/v1/parcels?${new URLSearchParams(Object.entries(q).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)]))}`); }
  async *allParcels(q: { district?: string; bbox?: string } = {}) { let cursor: string | undefined; do { const p = await this.parcels({ ...q, limit: 500, cursor }); yield* p.items; cursor = p.nextCursor ?? undefined; } while (cursor); }
  parcel(id: string) { return this.req<ParcelSummary>("GET", `/v1/parcels/${id}`); }
  neighbors(id: string, meters = 300) { return this.req<{ count: number; items: ParcelSummary[] }>("GET", `/v1/parcels/${id}/neighbors?meters=${meters}`); }
  analyze(parcelId: string, body: { assumptions?: Partial<Assumptions>; faults?: Fault[] } = {}, idempotencyKey?: string) { return this.req<AnalyzeResponse>("POST", `/v1/parcels/${parcelId}/analyze`, body, idempotencyKey); }
  analysis(id: string) { return this.req<Analysis>("GET", `/v1/analyses/${id}`); }
  analyses(parcelId: string) { return this.req<{ items: Analysis[] }>("GET", `/v1/parcels/${parcelId}/analyses`); }
  findings(id: string) { return this.req<{ items: Record<string, unknown>[] }>("GET", `/v1/analyses/${id}/findings`); }
  convene(id: string, faults: Fault[] = [], idempotencyKey?: string) { return this.req<ConveneResponse>("POST", `/v1/analyses/${id}/convene`, { faults }, idempotencyKey); }
  approve(id: string, body: { note?: string; acceptFlagged?: boolean } = {}, idempotencyKey?: string) { return this.req<{ status: string; approvedBy: string; at: string; memoMarkdown: string; memoHash: string }>("POST", `/v1/analyses/${id}/approve`, body, idempotencyKey); }
  agentMap(id: string) { return this.req<{ runId: string | null; invocations: Invocation[]; summary: CostSummary }>("GET", `/v1/analyses/${id}/agent-map`); }
  costs() { return this.req<CostSummary>("GET", "/v1/costs"); }
  /** Live workflow progress for a parcel. */
  stream(parcelId: string, onMessage: (m: unknown) => void) { const ws = new WebSocket(`${this.base.replace(/^http/, "ws")}/v1/parcels/${parcelId}/stream`); ws.onmessage = (e) => onMessage(JSON.parse(String(e.data))); return () => ws.close(); }
}
