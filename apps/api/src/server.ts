// ATLAS API (one Fastify process standing in for the gateway, parcel/zoning/market/environment/mobility services, scenario and
// finance services and the committee; see README "Not built"). The multi-agent workflow runs in-process through packages/domain
// + packages/agents and persists findings, scenarios, pro formas and Appendix C agent_invocations per tenant, on PostGIS.
import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import websocket from "@fastify/websocket";
import swagger from "@fastify/swagger";
import { randomBytes } from "node:crypto";
import { AGENT_RESULT_SCHEMA, summarize, type Fault, type Finding, type Invocation } from "../../../packages/agents/src/index.ts";
import { analyze, convene, memoMarkdown, uuidFor, type AnalysisResult, type Assumptions, type Challenge, type City, type Parcel, type ProForma, type Program, type Recommendation, type WorkflowProgress } from "../../../packages/domain/src/index.ts";
import { audit, canonical, pool, sha256, withTenant } from "./db.ts";
import type pg from "pg";

interface Auth { org: string; slug: string; role: "viewer" | "operator" | "admin"; label: string }
declare module "fastify" { interface FastifyRequest { auth?: Auth; traceId: string; t0: bigint } }

class ApiError extends Error {
  status: number; code: string; details?: unknown;
  constructor(status: number, code: string, message: string, details?: unknown) { super(message); this.status = status; this.code = code; this.details = details; }
}

const Err = { type: "object", properties: { error: { type: "object", properties: { code: { type: "string" }, message: { type: "string" }, traceId: { type: "string" }, details: {} }, required: ["code", "message"] } }, required: ["error"] };
const Any = { type: "object", additionalProperties: true };
const Page = (item: object) => ({ type: "object", required: ["items"], properties: { items: { type: "array", items: item }, nextCursor: { type: ["string", "null"] } } });
const ParcelS = { type: "object", required: ["id", "parcelNumber", "address", "district"], properties: { id: { type: "string", format: "uuid" }, parcelNumber: { type: "string" }, address: { type: "string" }, district: { type: "string" }, areaSqft: { type: "number" }, currentUse: { type: "string" }, floodZone: { type: "string" }, submarket: { type: "string" }, overlays: { type: "array", items: { type: "string" } }, geometry: { type: "object", additionalProperties: true } } };
const AnalysisS = { type: "object", required: ["id", "parcelId", "status"], properties: { id: { type: "string", format: "uuid" }, parcelId: { type: "string", format: "uuid" }, status: { type: "string", enum: ["analyzing", "costed", "reviewed", "approved"] }, workflowStatus: { type: ["string", "null"] }, envelope: { type: ["object", "null"], additionalProperties: true }, assumptions: { type: ["object", "null"], additionalProperties: true }, recommendation: { type: ["object", "null"], additionalProperties: true }, review: { type: ["array", "null"], items: Any }, approval: { type: ["object", "null"], additionalProperties: true }, scenarios: { type: "array", items: Any }, createdAt: { type: "string" } } };
const idemHeader = { type: "object", properties: { "idempotency-key": { type: "string", minLength: 8, maxLength: 128 } }, required: ["idempotency-key"] };
const sec = [{ bearer: [] }];
const uuidish = (s: string) => /^[0-9a-f-]{8,36}$/.test(s);
const PRESET: Record<string, Partial<Assumptions>> = {};
void PRESET;

/** Simple token bucket per credential (or IP for anonymous calls). Headers follow the IETF RateLimit draft names. */
function limiter(capacity: number, perSec: number) {
  const b = new Map<string, { tokens: number; at: number }>();
  return (key: string) => {
    const now = Date.now(), s = b.get(key) ?? { tokens: capacity, at: now };
    s.tokens = Math.min(capacity, s.tokens + ((now - s.at) / 1000) * perSec); s.at = now;
    const ok = s.tokens >= 1;
    if (ok) s.tokens -= 1;
    b.set(key, s);
    return { ok, remaining: Math.floor(s.tokens), resetS: Math.ceil((capacity - s.tokens) / perSec) };
  };
}

type Row = Record<string, unknown>;
const iso = (x: unknown) => (x ? new Date(x as string).toISOString() : null);
const rowToParcel = (x: Row) => ({ id: x.id as string, parcelNumber: x.parcel_number as string, address: x.address as string, district: x.district_code as string, areaSqft: Number(x.area_sqft), currentUse: x.current_use as string, floodZone: x.flood_zone as string, submarket: x.submarket as string, overlays: (x.overlays ?? []) as string[], ...(x.geojson ? { geometry: JSON.parse(x.geojson as string) } : {}) });
const rowToDomainParcel = (x: Row): Parcel => {
  const ring = (JSON.parse(x.geojson as string) as { coordinates: [number, number][][] }).coordinates[0];
  return { id: x.id as string, number: x.parcel_number as string, address: x.address as string, district: x.district_code as Parcel["district"], submarket: x.submarket as string, overlays: (x.overlays ?? []) as string[], geom: ring, local: x.local as Parcel["local"], areaSqft: Number(x.area_sqft), currentUse: x.current_use as Parcel["currentUse"], existingHeightFt: Number(x.existing_height_ft), floodZone: x.flood_zone as Parcel["floodZone"], heat: Number(x.heat), owner: x.owner_metadata as Parcel["owner"] };
};
const rowToInvocation = (x: Row): Invocation => ({ id: x.id as string, tenant_id: x.tenant_id as string, workflow_name: x.workflow_name as string, workflow_run_id: x.workflow_run_id as string, agent_name: x.agent_name as string, model_alias: x.model_alias as Invocation["model_alias"], effort: x.effort as Invocation["effort"], prompt_version: x.prompt_version as string, started_at: iso(x.started_at)!, completed_at: iso(x.completed_at)!, input_tokens: Number(x.input_tokens), output_tokens: Number(x.output_tokens), estimated_cost_usd: Number(x.estimated_cost_usd), latency_ms: Number(x.latency_ms), retry_count: Number(x.retry_count), status: x.status as Invocation["status"], error_code: (x.error_code as string) ?? null, result_hash: (x.result_hash as string) ?? null, escalated_from: (x.escalated_from as Invocation["escalated_from"]) ?? null });
const rowToAnalysis = (x: Row, scenarios: unknown[] = []) => ({ id: x.id, parcelId: x.parcel_id, status: x.status, workflowStatus: x.workflow_status ?? null, envelope: x.envelope ?? null, assumptions: x.assumptions ?? null, recommendation: x.recommendation ?? null, review: x.review ?? null, approval: x.approval ?? null, scenarios, createdAt: iso(x.created_at) });

const PARCEL_COLS = "id, parcel_number, address, district_code, area_sqft, current_use, owner_metadata, submarket, overlays, local, existing_height_ft, flood_zone, heat, ST_AsGeoJSON(geom) AS geojson";

export async function build(opts: { rateLimit?: number; logger?: boolean; latencyScale?: number } = {}) {
  const app = Fastify({ logger: opts.logger ?? true, genReqId: () => randomBytes(8).toString("hex"), bodyLimit: 4 * 1024 * 1024 });
  const limit = limiter(opts.rateLimit ?? 120, (opts.rateLimit ?? 120) / 60);
  const metrics = new Map<string, { n: number; errors: number; lat: number[] }>();
  const streams = new Map<string, Set<(m: unknown) => void>>(); // parcel id -> websocket senders
  let wsClients = 0;

  await app.register(swagger, {
    openapi: { openapi: "3.1.0", info: { title: "ATLAS API", version: "1.0.0", description: "Real-estate development intelligence on a synthetic city. Mutations need an Idempotency-Key header. Errors are {error:{code,message,traceId}}. Lists are paginated with ?limit and ?cursor (nextCursor). Model calls are simulated (deterministic analyzers charged tokens at a price table); the routing, escalation and telemetry are real." },
      components: { securitySchemes: { bearer: { type: "http", scheme: "bearer" } }, schemas: { AgentResult: AGENT_RESULT_SCHEMA as unknown as object } }, servers: [{ url: "http://localhost:8550" }] },
  });
  await app.register(websocket);

  // ---- cross-cutting: trace context, auth, rate limit, CORS, security headers, metrics ----
  app.addHook("onRequest", async (req, reply) => {
    req.t0 = process.hrtime.bigint();
    const m = /^00-([0-9a-f]{32})-([0-9a-f]{16})-0[01]$/.exec(String(req.headers.traceparent ?? ""));
    req.traceId = m ? m[1] : randomBytes(16).toString("hex");
    reply.header("traceparent", `00-${req.traceId}-${randomBytes(8).toString("hex")}-01`);
    reply.header("x-content-type-options", "nosniff").header("referrer-policy", "no-referrer").header("cache-control", "no-store");
    const origin = String(req.headers.origin ?? "");
    const allowed = (process.env.CORS_ORIGINS ?? "http://localhost:8551,http://127.0.0.1:8551,http://localhost:3000").split(",");
    if (allowed.includes(origin)) reply.header("access-control-allow-origin", origin).header("vary", "origin").header("access-control-allow-headers", "authorization,content-type,idempotency-key,traceparent").header("access-control-expose-headers", "traceparent,ratelimit-limit,ratelimit-remaining,ratelimit-reset");
    if (req.method === "OPTIONS") return reply.code(204).send();
    const h = String(req.headers.authorization ?? "");
    if (h.startsWith("Bearer ")) {
      const r = await pool.query("SELECT t.role, t.label, o.id, o.slug FROM api_tokens t JOIN organizations o ON o.id = t.organization_id WHERE t.token_sha256 = $1", [sha256(h.slice(7))]);
      if (!r.rows[0]) throw new ApiError(401, "unauthenticated", "unknown token");
      req.auth = { org: r.rows[0].id, slug: r.rows[0].slug, role: r.rows[0].role, label: r.rows[0].label };
    }
    const rl = limit(req.auth?.label ?? req.ip);
    reply.header("ratelimit-limit", opts.rateLimit ?? 120).header("ratelimit-remaining", rl.remaining).header("ratelimit-reset", rl.resetS);
    if (!rl.ok) { reply.header("retry-after", rl.resetS); throw new ApiError(429, "rate_limited", "too many requests"); }
  });
  app.addHook("onResponse", async (req, reply) => {
    const route = `${req.method} ${req.routeOptions.url ?? "unmatched"}`;
    const m = metrics.get(route) ?? { n: 0, errors: 0, lat: [] };
    m.n++; if (reply.statusCode >= 500) m.errors++;
    m.lat.push(Number(process.hrtime.bigint() - req.t0) / 1e6); if (m.lat.length > 2000) m.lat.shift();
    metrics.set(route, m);
    req.log.info({ traceId: req.traceId, route, status: reply.statusCode, tenant: req.auth?.slug }, "request");
  });
  app.setErrorHandler((e: Error & { statusCode?: number; validation?: unknown }, req, reply) => {
    if (e instanceof ApiError) return reply.code(e.status).send({ error: { code: e.code, message: e.message, traceId: req.traceId, details: e.details } });
    if (e.validation) return reply.code(400).send({ error: { code: "invalid_request", message: e.message, traceId: req.traceId } });
    req.log.error({ err: e, traceId: req.traceId }, "unhandled");
    return reply.code(e.statusCode && e.statusCode < 500 ? e.statusCode : 500).send({ error: { code: "internal", message: e.statusCode && e.statusCode < 500 ? e.message : "internal error", traceId: req.traceId } });
  });

  const need = (req: FastifyRequest, role?: "operator"): Auth => {
    if (!req.auth) throw new ApiError(401, "unauthenticated", "Bearer token required");
    if (role && req.auth.role === "viewer") throw new ApiError(403, "forbidden", "viewer tokens cannot change anything");
    return req.auth;
  };
  /** Idempotency: same key + same body replays the stored response; same key + different body is a conflict. */
  async function idempotent(req: FastifyRequest, reply: FastifyReply, run: () => Promise<{ status: number; body: unknown }>) {
    const a = need(req, "operator");
    const key = String(req.headers["idempotency-key"]);
    const hash = sha256(JSON.stringify(req.body ?? null) + req.url);
    const prior = await withTenant(a.org, (c) => c.query("SELECT request_sha256, status, response FROM idempotency_keys WHERE key = $1", [key]));
    if (prior.rows[0]) {
      if (prior.rows[0].request_sha256 !== hash) throw new ApiError(409, "idempotency_conflict", "this Idempotency-Key was used with a different request");
      return reply.code(prior.rows[0].status).header("idempotent-replayed", "true").send(prior.rows[0].response);
    }
    const out = await run();
    await withTenant(a.org, (c) => c.query("INSERT INTO idempotency_keys (tenant_id, key, method, path, request_sha256, status, response) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING", [a.org, key, req.method, req.url, hash, out.status, out.body]));
    return reply.code(out.status).send(out.body);
  }
  const getParcelRow = async (org: string, id: string) => {
    if (!uuidish(id)) throw new ApiError(400, "invalid_request", "bad id");
    const r = await withTenant(org, (c) => c.query(`SELECT ${PARCEL_COLS} FROM parcels WHERE id::text LIKE $1 || '%' LIMIT 2`, [id]));
    if (r.rows.length !== 1) throw new ApiError(404, "not_found", `no parcel ${id}`); // another tenant's rows are invisible, so they 404 too
    return r.rows[0] as Row;
  };
  const getAnalysis = async (org: string, id: string) => {
    if (!uuidish(id)) throw new ApiError(400, "invalid_request", "bad id");
    const r = await withTenant(org, (c) => c.query("SELECT * FROM analyses WHERE id::text LIKE $1 || '%' LIMIT 2", [id]));
    if (r.rows.length !== 1) throw new ApiError(404, "not_found", `no analysis ${id}`);
    return r.rows[0] as Row;
  };
  /** The tenant's city as the domain package wants it. Parcels are loaded in full, as the neighbour scan needs their use and height. */
  const loadCity = async (org: string): Promise<City> => withTenant(org, async (c) => {
    const layers = Object.fromEntries((await c.query("SELECT layer, data FROM city_layers")).rows.map((x) => [x.layer, x.data]));
    return {
      ...layers.meta, parcels: (await c.query(`SELECT ${PARCEL_COLS} FROM parcels ORDER BY parcel_number`)).rows.map(rowToDomainParcel),
      zoningRules: (await c.query("SELECT id, jurisdiction, district_code, section, topic, effective_date, source_uri, raw_text FROM zoning_rules ORDER BY section, id")).rows.map((x) => ({ id: x.id, jurisdiction: x.jurisdiction, district: x.district_code, section: x.section, topic: x.topic, effectiveDate: new Date(x.effective_date).toISOString().slice(0, 10), sourceUri: x.source_uri, text: x.raw_text })),
      comps: (await c.query("SELECT id, submarket, kind, use_type, value, year, size_sqft, ST_X(geom) AS lon, ST_Y(geom) AS lat, note FROM comps ORDER BY id")).rows.map((x) => ({ id: x.id, submarket: x.submarket, kind: x.kind, use: x.use_type, value: Number(x.value), year: x.year, sizeSqft: Number(x.size_sqft), lon: x.lon, lat: x.lat, note: x.note })),
      hazards: layers.hazards, transit: layers.transit, amenities: layers.amenities, roads: layers.roads, submarkets: layers.submarkets, districts: layers.districts,
    } as City;
  });
  const publish = (parcel: string, m: unknown) => { for (const s of streams.get(parcel) ?? []) s(m); };
  const persistInvocations = async (c: pg.PoolClient, org: string, runId: string, invs: Invocation[]) => {
    for (const i of invs) await c.query("INSERT INTO agent_invocations (id, tenant_id, workflow_name, workflow_run_id, agent_name, model_alias, effort, prompt_version, started_at, completed_at, input_tokens, output_tokens, estimated_cost_usd, latency_ms, retry_count, status, error_code, result_hash, escalated_from) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)",
      [uuidFor(4, Number.parseInt(sha256(i.id + i.agent_name + i.started_at).slice(0, 7), 16)), org, i.workflow_name, runId, i.agent_name, i.model_alias, i.effort, i.prompt_version, i.started_at, i.completed_at, i.input_tokens, i.output_tokens, i.estimated_cost_usd, i.latency_ms, i.retry_count, i.status, i.error_code, i.result_hash, i.escalated_from]);
  };

  // ---- routes ----
  app.get("/healthz", { schema: { hide: true } }, async () => { await pool.query("SELECT 1"); return { ok: true }; });
  app.get("/openapi.json", { schema: { hide: true } }, async () => app.swagger());
  app.get("/metrics", { schema: { hide: true } }, async (_, reply) => {
    const q = (a: number[], p: number) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : 0; };
    const lines = ["# TYPE atlas_requests_total counter", "# TYPE atlas_request_errors_total counter", "# TYPE atlas_request_latency_ms summary"];
    for (const [r, m] of metrics) { const l = `route="${r}"`; lines.push(`atlas_requests_total{${l}} ${m.n}`, `atlas_request_errors_total{${l}} ${m.errors}`); for (const p of [0.5, 0.95, 0.99]) lines.push(`atlas_request_latency_ms{${l},quantile="${p}"} ${q(m.lat, p).toFixed(2)}`); }
    lines.push(`atlas_db_pool_total ${pool.totalCount}`, `atlas_db_pool_idle ${pool.idleCount}`, `atlas_ws_subscriptions ${wsClients}`);
    return reply.type("text/plain; version=0.0.4").send(lines.join("\n") + "\n");
  });

  app.get("/v1/city", { schema: { tags: ["parcels"], security: sec, summary: "The tenant's whole city in the shape the web app loads (parcels as GeoJSON-ready rings, zoning, comps, hazards, transit)", querystring: { type: "object", properties: { simulate: { type: "string", enum: ["outage"] } } }, response: { 200: Any, 401: Err, 503: Err } } }, async (req) => {
    const a = need(req);
    if ((req.query as { simulate?: string }).simulate === "outage") throw new ApiError(503, "feed_unavailable", "city data store unavailable (simulated outage)");
    return loadCity(a.org);
  });

  app.get("/v1/parcels", { schema: { tags: ["parcels"], security: sec, summary: "Parcels with GeoJSON geometry, filterable by district and by bounding box (PostGIS)", querystring: { type: "object", properties: { district: { type: "string" }, bbox: { type: "string", description: "minLon,minLat,maxLon,maxLat" }, limit: { type: "integer", minimum: 1, maximum: 500, default: 50 }, cursor: { type: "string" } } }, response: { 200: Page(ParcelS), 400: Err, 401: Err } } }, async (req) => {
    const a = need(req);
    const q = req.query as { district?: string; bbox?: string; limit: number; cursor?: string };
    const bb = q.bbox ? q.bbox.split(",").map(Number) : null;
    if (bb && (bb.length !== 4 || bb.some((x) => !Number.isFinite(x)))) throw new ApiError(400, "invalid_request", "bbox must be minLon,minLat,maxLon,maxLat");
    const after = q.cursor ? Buffer.from(q.cursor, "base64url").toString() : "";
    const r = await withTenant(a.org, (c) => c.query(`SELECT ${PARCEL_COLS} FROM parcels WHERE parcel_number > $1 AND ($2::text IS NULL OR district_code = $2) AND ($3::float8 IS NULL OR geom && ST_MakeEnvelope($3, $4, $5, $6, 4326)) ORDER BY parcel_number LIMIT $7`, [after, q.district ?? null, bb?.[0] ?? null, bb?.[1] ?? null, bb?.[2] ?? null, bb?.[3] ?? null, q.limit + 1]));
    const items = r.rows.slice(0, q.limit).map(rowToParcel);
    return { items, nextCursor: r.rows.length > q.limit ? Buffer.from(items.at(-1)!.parcelNumber).toString("base64url") : null };
  });
  app.get("/v1/parcels/:id", { schema: { tags: ["parcels"], security: sec, params: { type: "object", properties: { id: { type: "string" } } }, response: { 200: ParcelS, 400: Err, 401: Err, 404: Err } } }, async (req) => rowToParcel(await getParcelRow(need(req).org, (req.params as { id: string }).id)));
  app.get("/v1/parcels/:id/neighbors", { schema: { tags: ["parcels"], security: sec, summary: "Parcels within a radius of this one (PostGIS ST_DWithin on geography)", params: { type: "object", properties: { id: { type: "string" } } }, querystring: { type: "object", properties: { meters: { type: "integer", minimum: 10, maximum: 2000, default: 300 } } }, response: { 200: { type: "object", properties: { count: { type: "integer" }, items: { type: "array", items: ParcelS } } }, 401: Err, 404: Err } } }, async (req) => {
    const a = need(req); const p = await getParcelRow(a.org, (req.params as { id: string }).id);
    const r = await withTenant(a.org, (c) => c.query(`SELECT ${PARCEL_COLS} FROM parcels WHERE id <> $1 AND ST_DWithin(geom::geography, (SELECT geom::geography FROM parcels WHERE id = $1), $2) ORDER BY parcel_number LIMIT 200`, [p.id, (req.query as { meters: number }).meters]));
    return { count: r.rows.length, items: r.rows.map(rowToParcel) };
  });

  app.post("/v1/parcels/:id/analyze", { schema: { tags: ["workflow"], security: sec, summary: "Run the due-diligence agents on a parcel (parcel, zoning, market, environment, mobility in parallel), the zoning envelope, the design-scenario agent and one pro forma per program; persists findings, scenarios, pro formas and agent_invocations", headers: idemHeader, params: { type: "object", properties: { id: { type: "string" } } }, body: { type: "object", properties: { assumptions: { type: "object", additionalProperties: { type: "number" } }, faults: { type: "array", maxItems: 8, items: { type: "object", required: ["code", "remaining"], properties: { code: { type: "string", enum: ["rate_limited", "provider_error", "timeout"] }, model: { type: "string", enum: ["haiku", "sonnet", "opus"] }, agent: { type: "string" }, remaining: { type: "integer", minimum: 1, maximum: 100 } } } } } }, response: { 201: { type: "object", additionalProperties: true, properties: { analysisId: { type: "string" }, runId: { type: "string" }, status: { type: "string" }, findings: { type: "integer" }, programs: { type: "integer" }, costUsd: { type: "number" }, escalations: Any, envelope: Any, scenarios: { type: "array", items: Any }, invocations: { type: "array", items: Any } } }, 400: Err, 401: Err, 403: Err, 404: Err, 409: Err } } }, async (req, reply) =>
    idempotent(req, reply, async () => {
      const a = need(req, "operator");
      const p = await getParcelRow(a.org, (req.params as { id: string }).id);
      const body = (req.body ?? {}) as { faults?: Fault[]; assumptions?: Partial<Assumptions> };
      const city = await loadCity(a.org);
      const runId = uuidFor(6, Number.parseInt(sha256(String(req.headers["idempotency-key"]) + a.org).slice(0, 7), 16));
      const analysisId = uuidFor(7, Number.parseInt(sha256(runId).slice(0, 7), 16));
      publish(p.id as string, { type: "status", status: "analyzing", runId });
      const res = await analyze(city, p.id as string, { runId, tenant: a.org, latencyScale: opts.latencyScale ?? 0.05, faults: body.faults ?? [], assumptions: body.assumptions, onProgress: (x: WorkflowProgress) => publish(p.id as string, { type: "progress", ...x }) });
      await withTenant(a.org, async (c) => {
        await c.query("INSERT INTO analyses (id, tenant_id, parcel_id, run_id, status, workflow_status, envelope, assumptions, raw_input_tokens, created_by) VALUES ($1,$2,$3,$4,'costed',$5,$6,$7,$8,$9)", [analysisId, a.org, p.id, runId, res.status, res.envelope, res.assumptions, res.rawInputTokens, a.label]);
        for (const f of res.findings) await c.query("INSERT INTO findings (id, tenant_id, analysis_id, run_id, agent_name, finding_type, confidence, summary, evidence_ids, structured_output) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
          [uuidFor(5, Number.parseInt(sha256(runId + f.id).slice(0, 7), 16)), a.org, analysisId, runId, agentFor(f.type), f.type, f.confidence, f.summary, f.evidence, { entities: f.entities, data: f.data, findingKey: f.id }]);
        for (const pr of res.programs) {
          const sid = uuidFor(3, Number.parseInt(sha256(analysisId + pr.id).slice(0, 7), 16));
          await c.query("INSERT INTO development_scenarios (id, tenant_id, parcel_id, analysis_id, name, program, massing, assumptions) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)", [sid, a.org, p.id, analysisId, pr.name, pr, JSON.stringify(pr.massing), res.assumptions]);
          const pf = res.proformas.find((x) => x.programId === pr.id);
          if (pf) await c.query("INSERT INTO pro_formas (scenario_id, tenant_id, total_cost, stabilized_noi, yield_on_cost, irr, npv, sensitivity, detail) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)", [sid, a.org, pf.totalCost, pf.stabilizedNoi, pf.yieldOnCost, pf.irr, pf.npv, JSON.stringify({ grid: pf.sensitivity, cap: pf.capSensitivity }), pf]);
        }
        await persistInvocations(c, a.org, runId, res.invocations);
        await audit(c, a.org, a.label, "parcel.analyze", analysisId, { runId, parcel: p.id, status: res.status, findings: res.findings.length, costUsd: summarize(res.invocations).totalCostUsd, envelopeHash: sha256(canonical(res.envelope)) }, req.traceId);
      });
      const s = summarize(res.invocations);
      publish(p.id as string, { type: "status", status: "done", runId, workflow: res.status });
      return { status: 201, body: { analysisId, runId, status: res.status, findings: res.findings.length, programs: res.programs.length, rejected: res.rejected.map((r) => ({ id: r.id, violations: r.violations })), costUsd: s.totalCostUsd, escalations: s.escalations, rawInputTokens: res.rawInputTokens, envelope: res.envelope, scenarios: res.programs.map((pr) => ({ ...pr, proforma: res.proformas.find((x) => x.programId === pr.id) ?? null })), invocations: res.invocations, ms: res.ms } };
    }));

  /** Rebuild the AnalysisResult the committee needs from the persisted rows. */
  const loadResult = async (org: string, an: Row): Promise<AnalysisResult> => withTenant(org, async (c) => {
    const f = (await c.query("SELECT * FROM findings WHERE analysis_id = $1 ORDER BY created_at, id", [an.id])).rows;
    const sc = (await c.query("SELECT s.program, p.detail FROM development_scenarios s LEFT JOIN pro_formas p ON p.scenario_id = s.id WHERE s.analysis_id = $1 ORDER BY s.created_at, s.id", [an.id])).rows;
    const findings: Finding[] = f.map((x) => ({ id: (x.structured_output as { findingKey: string }).findingKey, type: x.finding_type, summary: x.summary, confidence: Number(x.confidence), evidence: x.evidence_ids, entities: (x.structured_output as { entities: string[] }).entities, data: (x.structured_output as { data: Record<string, unknown> }).data }));
    const order = ["multifamily", "mixed-use", "mixed-use-bonus"];
    const rows = sc.sort((x, y) => order.indexOf(x.program.id) - order.indexOf(y.program.id));
    return { runId: an.run_id as string, status: an.workflow_status as "complete" | "partial", parcelId: an.parcel_id as string, agents: {} as AnalysisResult["agents"], findings, envelope: an.envelope as AnalysisResult["envelope"], programs: rows.map((x) => x.program as Program), rejected: [], proformas: rows.filter((x) => x.detail).map((x) => x.detail as ProForma), assumptions: an.assumptions as Assumptions, invocations: [], rawInputTokens: Number(an.raw_input_tokens), ms: 0 };
  });

  app.get("/v1/analyses/:id", { schema: { tags: ["workflow"], security: sec, params: { type: "object", properties: { id: { type: "string" } } }, response: { 200: AnalysisS, 400: Err, 401: Err, 404: Err } } }, async (req) => {
    const a = need(req); const an = await getAnalysis(a.org, (req.params as { id: string }).id);
    const sc = await withTenant(a.org, (c) => c.query("SELECT s.program, p.detail FROM development_scenarios s LEFT JOIN pro_formas p ON p.scenario_id = s.id WHERE s.analysis_id = $1 ORDER BY s.created_at, s.id", [an.id]));
    return rowToAnalysis(an, sc.rows.map((x) => ({ ...x.program, proforma: x.detail })));
  });
  app.get("/v1/parcels/:id/analyses", { schema: { tags: ["workflow"], security: sec, params: { type: "object", properties: { id: { type: "string" } } }, response: { 200: Page(AnalysisS), 401: Err, 404: Err } } }, async (req) => {
    const a = need(req); const p = await getParcelRow(a.org, (req.params as { id: string }).id);
    const r = await withTenant(a.org, (c) => c.query("SELECT * FROM analyses WHERE parcel_id = $1 ORDER BY created_at DESC LIMIT 50", [p.id]));
    return { items: r.rows.map((x) => rowToAnalysis(x)), nextCursor: null };
  });

  app.post("/v1/analyses/:id/convene", { schema: { tags: ["workflow"], security: sec, summary: "Convene the investment committee (opus) on the compact findings and pro forma totals; challenges each assumption, re-runs the deterministic pro forma with adjustments and ranks the programs", headers: idemHeader, params: { type: "object", properties: { id: { type: "string" } } }, body: { type: "object", properties: { faults: { type: "array", maxItems: 8, items: { type: "object", required: ["code", "remaining"], properties: { code: { type: "string", enum: ["rate_limited", "provider_error", "timeout"] }, model: { type: "string", enum: ["haiku", "sonnet", "opus"] }, agent: { type: "string" }, remaining: { type: "integer", minimum: 1, maximum: 100 } } } } } }, response: { 201: { type: "object", additionalProperties: true, properties: { recommendation: Any, challenges: { type: "array", items: Any }, unsupported: { type: "integer" }, weak: { type: "integer" }, committeeInputTokens: { type: "integer" }, costUsd: { type: "number" }, invocations: { type: "array", items: Any } } }, 400: Err, 401: Err, 403: Err, 404: Err, 409: Err } } }, async (req, reply) =>
    idempotent(req, reply, async () => {
      const a = need(req, "operator");
      const an = await getAnalysis(a.org, (req.params as { id: string }).id);
      const city = await loadCity(a.org);
      const res = await loadResult(a.org, an);
      if (!res.proformas.length) throw new ApiError(409, "no_costed_programs", "no program has a pro forma; re-run the analysis");
      const r = await convene(city, res, { runId: an.run_id as string, tenant: a.org, latencyScale: opts.latencyScale ?? 0.05, faults: ((req.body ?? {}) as { faults?: Fault[] }).faults ?? [], onProgress: (x: WorkflowProgress) => publish(an.parcel_id as string, { type: "progress", ...x }) });
      await withTenant(a.org, async (c) => {
        await c.query("UPDATE analyses SET status = 'reviewed', recommendation = $2, review = $3, committee_input_tokens = $4, updated_at = now() WHERE id = $1", [an.id, r.recommendation, JSON.stringify(r.challenges), r.committeeInputTokens]);
        await persistInvocations(c, a.org, an.run_id as string, r.invocations);
        await audit(c, a.org, a.label, "analysis.convene", an.id as string, { recommended: r.recommendation.recommended, unsupported: r.challenges.filter((x) => x.verdict === "unsupported").length, weak: r.challenges.filter((x) => x.verdict === "weak").length, recommendationHash: sha256(canonical(r.recommendation)) }, req.traceId);
      });
      publish(an.parcel_id as string, { type: "status", status: "reviewed", analysisId: an.id });
      return { status: 201, body: { recommendation: r.recommendation, challenges: r.challenges, unsupported: r.challenges.filter((x) => x.verdict === "unsupported").length, weak: r.challenges.filter((x) => x.verdict === "weak").length, committeeInputTokens: r.committeeInputTokens, costUsd: summarize(r.invocations).totalCostUsd, invocations: r.invocations, ms: r.ms } };
    }));

  app.post("/v1/analyses/:id/approve", { schema: { tags: ["workflow"], security: sec, summary: "Human approval gate: records who approved and returns the investment committee memo (markdown)", headers: idemHeader, params: { type: "object", properties: { id: { type: "string" } } }, body: { type: "object", properties: { note: { type: "string", maxLength: 500 }, acceptFlagged: { type: "boolean" } } }, response: { 201: { type: "object", properties: { status: { type: "string" }, approvedBy: { type: "string" }, at: { type: "string" }, memoMarkdown: { type: "string" }, memoHash: { type: "string" } } }, 400: Err, 401: Err, 403: Err, 404: Err, 409: Err } } }, async (req, reply) =>
    idempotent(req, reply, async () => {
      const a = need(req, "operator");
      const an = await getAnalysis(a.org, (req.params as { id: string }).id);
      const rec = an.recommendation as Recommendation | null, review = (an.review ?? []) as Challenge[];
      const b = (req.body ?? {}) as { note?: string; acceptFlagged?: boolean };
      if (!rec) throw new ApiError(409, "not_reviewed", "convene the committee first");
      const unsupported = review.filter((c) => c.verdict === "unsupported");
      if (unsupported.length && !b.acceptFlagged) throw new ApiError(409, "unsupported_assumptions", "the committee marked assumptions unsupported; approve with acceptFlagged=true to proceed with them flagged", { assumptions: unsupported.map((c) => c.assumptionId) });
      const res = await loadResult(a.org, an);
      const at = new Date().toISOString();
      const md = memoMarkdown(rec, review, res.programs, res.proformas, a.label, at) + (b.note ? `\n\nNote: ${b.note}\n` : "");
      const approval = { approvedBy: a.label, at, note: b.note ?? null, memoHash: sha256(md), acceptedFlagged: review.filter((c) => c.verdict !== "supported").map((c) => c.assumptionId) };
      await withTenant(a.org, async (c) => { await c.query("UPDATE analyses SET status = 'approved', approval = $2, updated_at = now() WHERE id = $1", [an.id, approval]); await audit(c, a.org, a.label, "analysis.approve", an.id as string, approval, req.traceId); });
      return { status: 201, body: { status: "approved", approvedBy: a.label, at, memoMarkdown: md, memoHash: approval.memoHash } };
    }));

  app.get("/v1/analyses/:id/findings", { schema: { tags: ["workflow"], security: sec, params: { type: "object", properties: { id: { type: "string" } } }, response: { 200: { type: "object", properties: { items: { type: "array", items: Any } } }, 401: Err, 404: Err } } }, async (req) => {
    const a = need(req); const an = await getAnalysis(a.org, (req.params as { id: string }).id);
    const r = await withTenant(a.org, (c) => c.query("SELECT agent_name, finding_type, confidence, summary, evidence_ids, structured_output FROM findings WHERE analysis_id = $1 ORDER BY created_at, id", [an.id]));
    return { items: r.rows.map((x) => ({ agent: x.agent_name, type: x.finding_type, confidence: Number(x.confidence), summary: x.summary, evidence: x.evidence_ids, ...(x.structured_output as object) })) };
  });
  app.get("/v1/analyses/:id/agent-map", { schema: { tags: ["workflow"], security: sec, summary: "Which agents ran for this analysis, on which model, why they escalated, and what it cost", params: { type: "object", properties: { id: { type: "string" } } }, response: { 200: { type: "object", properties: { runId: { type: ["string", "null"] }, invocations: { type: "array", items: Any }, summary: Any } }, 401: Err, 404: Err } } }, async (req) => {
    const a = need(req); const an = await getAnalysis(a.org, (req.params as { id: string }).id);
    const rows = await withTenant(a.org, (c) => c.query("SELECT * FROM agent_invocations WHERE workflow_run_id = $1 ORDER BY started_at, id", [an.run_id]));
    const inv = rows.rows.map(rowToInvocation);
    return { runId: an.run_id ?? null, invocations: inv, summary: summarize(inv) };
  });
  app.get("/v1/costs", { schema: { tags: ["workflow"], security: sec, summary: "Appendix C dashboards across the tenant's runs: cost per run, tokens by agent/model, escalation rate, retry waste, cache", response: { 200: Any, 401: Err } } }, async (req) => {
    const a = need(req);
    const rows = await withTenant(a.org, (c) => c.query("SELECT * FROM agent_invocations ORDER BY started_at, id"));
    return summarize(rows.rows.map(rowToInvocation));
  });
  app.get("/v1/audit", { schema: { tags: ["admin"], security: sec, response: { 200: { type: "object", properties: { items: { type: "array", items: Any }, chainValid: { type: "boolean" } } }, 401: Err } } }, async (req) => {
    const a = need(req);
    const r = await withTenant(a.org, (c) => c.query("SELECT tenant_id, actor, action, target, detail, prev_hash, hash, at FROM audit_log ORDER BY id"));
    let prev = "genesis", ok = true;
    for (const x of r.rows) { if (x.prev_hash !== prev || sha256(prev + canonical({ tenant: x.tenant_id, actor: x.actor, action: x.action, target: x.target, detail: x.detail })) !== x.hash) ok = false; prev = x.hash; }
    return { items: r.rows.map((x) => ({ actor: x.actor, action: x.action, target: x.target, at: x.at })), chainValid: ok };
  });
  app.post("/v1/telemetry", { schema: { hide: true } }, async (req, reply) => {
    const body = typeof req.body === "string" ? JSON.parse(req.body) : req.body;
    if (!body || typeof body !== "object") throw new ApiError(400, "invalid_request", "telemetry sample must be an object");
    await pool.query("INSERT INTO client_telemetry (sample) VALUES ($1)", [body]);
    return reply.code(204).send();
  });

  // live workflow progress for one parcel: the server pushes stage/agent events while an analysis or the committee runs
  app.get("/v1/parcels/:id/stream", { websocket: true, schema: { hide: true } }, (socket, req) => {
    const id = (req.params as { id: string }).id;
    wsClients++;
    const send = (m: unknown) => { try { socket.send(JSON.stringify(m)); } catch { /* closed */ } };
    const set = streams.get(id) ?? new Set(); set.add(send); streams.set(id, set);
    send({ type: "hello", parcel: id });
    socket.on("close", () => { set.delete(send); wsClients--; });
  });
  return app;
}

const agentFor = (type: string) =>
  /^(parcel_facts|site_geometry|neighborhood_context)$/.test(type) ? "parcel-agent"
    : /^(max_height|max_far|lot_coverage|setbacks|parking_min|ground_floor_use|height_bonus)$/.test(type) ? "zoning-agent"
    : /^(res_rent|retail_rent|land_value|res_demand|retail_demand|cap_rates)$/.test(type) ? "market-agent"
    : /^(flood_risk|heat_exposure|contamination|resilience)$/.test(type) ? "environment-agent"
    : /^(transit_access|amenity_access|road_access)$/.test(type) ? "mobility-agent"
    : /^program_/.test(type) ? "design-scenario-agent"
    : type === "pro_forma" ? "financial-agent" : "investment-committee-agent";
