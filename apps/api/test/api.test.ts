// API contract, authorization matrix, tenant isolation (RLS on PostGIS tables), idempotency, rate limits, the workflow through
// the API with persisted Appendix C telemetry, spatial queries, chaos faults, the approval gate, and the WebSocket progress
// stream. Every 2xx/4xx body is validated against the OpenAPI document the server publishes.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Ajv } from "ajv";
import pg from "pg";
import WebSocket from "ws";
import { migrate } from "../src/migrate.ts";
import { seed } from "../src/seed.ts";
import { build } from "../src/server.ts";
import { pool } from "../src/db.ts";
import { generateCity } from "../../../packages/domain/src/index.ts";

type App = Awaited<ReturnType<typeof build>>;
let app: App;
let spec: { paths: Record<string, Record<string, { responses: Record<string, { content?: { "application/json"?: { schema: object } } }> }>> };
const ajv = new Ajv({ strict: false, allErrors: true });
ajv.addFormat("uuid", /^[0-9a-f-]{36}$/).addFormat("date-time", (s: string) => !Number.isNaN(Date.parse(s)));
const OP = { authorization: "Bearer meridian-analyst-demo" }, VIEW = { authorization: "Bearer meridian-viewer-demo" }, OTHER = { authorization: "Bearer keystone-analyst-demo" };
const DEMO = generateCity(11).demoParcelId;
let analysisId = "";

async function call(method: "GET" | "POST", url: string, headers: Record<string, string> = {}, body?: unknown, route?: string) {
  const r = await app.inject({ method, url, headers: body ? { "content-type": "application/json", ...headers } : headers, payload: body ? JSON.stringify(body) : undefined });
  const path = route ?? url.split("?")[0];
  const schema = spec.paths[path]?.[method.toLowerCase()]?.responses?.[String(r.statusCode)]?.content?.["application/json"]?.schema;
  if (schema && r.headers["content-type"]?.toString().includes("json")) {
    const ok = ajv.validate(schema, r.json());
    if (!ok) throw new Error(`${method} ${url} ${r.statusCode} does not match its OpenAPI schema: ${ajv.errorsText()}`);
  }
  return r;
}
const ANALYZE = (id: string, key: string, h = OP, body?: unknown) => call("POST", `/v1/parcels/${id}/analyze`, { ...h, "idempotency-key": key }, body ?? {}, "/v1/parcels/{id}/analyze");
const CONVENE = (id: string, key: string, h = OP, body?: unknown) => call("POST", `/v1/analyses/${id}/convene`, { ...h, "idempotency-key": key }, body ?? {}, "/v1/analyses/{id}/convene");
const APPROVE = (id: string, key: string, h = OP, body?: unknown) => call("POST", `/v1/analyses/${id}/approve`, { ...h, "idempotency-key": key }, body ?? {}, "/v1/analyses/{id}/approve");

beforeAll(async () => {
  await migrate();
  await seed(undefined, true);
  app = await build({ logger: false, rateLimit: 60, latencyScale: 0 });
  await app.ready();
  spec = app.swagger() as unknown as typeof spec;
}, 180_000);
afterAll(async () => { await app.close(); await pool.end(); });

describe("OpenAPI document", () => {
  it("is 3.1, covers the workflow routes and publishes the agent contract schema", () => {
    const s = app.swagger() as { openapi: string; paths: Record<string, unknown>; components: { schemas: Record<string, unknown> } };
    expect(s.openapi).toBe("3.1.0");
    for (const p of ["/v1/city", "/v1/parcels", "/v1/parcels/{id}", "/v1/parcels/{id}/neighbors", "/v1/parcels/{id}/analyze", "/v1/analyses/{id}", "/v1/analyses/{id}/convene", "/v1/analyses/{id}/approve", "/v1/analyses/{id}/agent-map", "/v1/analyses/{id}/findings", "/v1/costs"]) expect(Object.keys(s.paths)).toContain(p);
    expect(s.components.schemas.AgentResult).toBeTruthy();
  });
});

describe("authorization matrix and tenant isolation", () => {
  it("needs a token; unknown tokens are rejected; viewers read but cannot change", async () => {
    expect((await call("GET", "/v1/parcels")).statusCode).toBe(401);
    expect((await call("GET", "/v1/parcels", { authorization: "Bearer nope" })).statusCode).toBe(401);
    const r = await call("GET", "/v1/parcels?limit=3", VIEW);
    expect(r.json().items).toHaveLength(3); expect(r.json().nextCursor).toBeTruthy();
    expect((await ANALYZE(DEMO, "viewer-run-0001", VIEW)).statusCode).toBe(403);
  });
  it("another tenant cannot see, analyze or guess Meridian's parcels, city or costs", async () => {
    expect((await call("GET", "/v1/parcels", OTHER)).json().items).toHaveLength(0);
    expect((await call("GET", `/v1/parcels/${DEMO}`, OTHER, undefined, "/v1/parcels/{id}")).statusCode).toBe(404);
    expect((await call("GET", `/v1/parcels/${DEMO.slice(0, 8)}`, OTHER, undefined, "/v1/parcels/{id}")).statusCode).toBe(404);
    expect((await ANALYZE(DEMO, "tenant-escape-1", OTHER)).statusCode).toBe(404);
    expect((await call("GET", "/v1/city", OTHER)).json().parcels ?? []).toHaveLength(0);
    expect((await call("GET", "/v1/costs", OTHER)).json().invocations).toBe(0);
  });
  it("row-level security holds on the PostGIS tables for a WHERE-less query and a cross-tenant insert, with an empty app.tenant", async () => {
    const c = new pg.Client({ connectionString: process.env.DATABASE_URL ?? "postgresql://atlas_app:app-dev-only@127.0.0.1:55550/atlas" });
    await c.connect();
    for (const t of ["parcels", "comps", "zoning_rules", "analyses", "findings", "agent_invocations", "city_layers"]) expect((await c.query(`SELECT count(*)::int n FROM ${t}`)).rows[0].n, t).toBe(0);
    expect((await c.query("SELECT count(*)::int n FROM parcels WHERE ST_DWithin(geom::geography, ST_SetSRID(ST_MakePoint(-140.25, 38.1), 4326)::geography, 1e7)")).rows[0].n).toBe(0); // a spatial query sees nothing either
    const keystone = (await c.query("SELECT id FROM organizations WHERE slug = 'keystone'")).rows[0].id;
    await c.query("BEGIN"); await c.query("SELECT set_config('app.tenant', $1, true)", [keystone]);
    expect((await c.query("SELECT count(*)::int n FROM parcels")).rows[0].n).toBe(0);
    await expect(c.query("INSERT INTO parcels (id, tenant_id, parcel_number, district_code, local) SELECT gen_random_uuid(), id, 'X-1', 'CM-2', '{}' FROM organizations WHERE slug = 'meridian'")).rejects.toThrow(/row-level security/);
    await c.query("ROLLBACK"); await c.end();
  });
});

describe("parcels and spatial queries (PostGIS)", () => {
  it("stores the blueprint's GEOMETRY(POLYGON,4326) and serves it as GeoJSON; district and bbox filters use the spatial index", async () => {
    const r = await call("GET", `/v1/parcels/${DEMO}`, VIEW, undefined, "/v1/parcels/{id}");
    expect(r.statusCode).toBe(200);
    const p = r.json();
    expect(p).toMatchObject({ parcelNumber: expect.any(String), district: "CM-2", floodZone: "AE", overlays: ["TO"], address: "410 Cannery St" });
    expect(p.geometry.type).toBe("Polygon"); expect(p.geometry.coordinates[0]).toHaveLength(5); expect(p.geometry.coordinates[0][0]).toEqual(p.geometry.coordinates[0][4]);
    const [lon, lat] = p.geometry.coordinates[0][0];
    const box = await call("GET", `/v1/parcels?bbox=${lon - 0.0005},${lat - 0.0005},${lon + 0.0005},${lat + 0.0005}&limit=100`, VIEW, undefined, "/v1/parcels");
    expect(box.json().items.length).toBeGreaterThan(3); expect(box.json().items.length).toBeLessThan(40);
    expect(box.json().items.some((x: { id: string }) => x.id === DEMO)).toBe(true);
    expect((await call("GET", "/v1/parcels?bbox=1,2,3", VIEW, undefined, "/v1/parcels")).statusCode).toBe(400);
    const cm2 = await call("GET", "/v1/parcels?district=CM-2&limit=500", VIEW, undefined, "/v1/parcels");
    expect(cm2.json().items.every((x: { district: string }) => x.district === "CM-2")).toBe(true);
    const all: string[] = []; let cursor = "";
    do { const pg2 = (await call("GET", `/v1/parcels?limit=500${cursor ? `&cursor=${cursor}` : ""}`, VIEW, undefined, "/v1/parcels")).json(); all.push(...pg2.items.map((x: { id: string }) => x.id)); cursor = pg2.nextCursor ?? ""; } while (cursor);
    expect(all.length).toBe(1900); expect(new Set(all).size).toBe(1900);
  });
  it("finds neighbours within a radius with ST_DWithin on geography", async () => {
    const r = await call("GET", `/v1/parcels/${DEMO}/neighbors?meters=120`, VIEW, undefined, "/v1/parcels/{id}/neighbors");
    expect(r.statusCode).toBe(200);
    expect(r.json().count).toBeGreaterThan(5); expect(r.json().items.every((x: { id: string }) => x.id !== DEMO)).toBe(true);
    const wide = await call("GET", `/v1/parcels/${DEMO}/neighbors?meters=300`, VIEW, undefined, "/v1/parcels/{id}/neighbors");
    expect(wide.json().count).toBeGreaterThan(r.json().count);
  });
  it("serves the city to the web app: parcels, rules with citations, comps with geometry, layers", async () => {
    const c = (await call("GET", "/v1/city", VIEW)).json();
    expect(c.parcels).toHaveLength(1900); expect(c.zoningRules).toHaveLength(53); expect(c.comps).toHaveLength(593);
    expect(c.zoningRules[0].section).toMatch(/^33\./); expect(c.hazards.length).toBeGreaterThan(100); expect(c.demoParcelId).toBe(DEMO);
    expect(c.parcels.find((p: { id: string }) => p.id === DEMO).geom).toHaveLength(5);
    expect(c.comps.every((x: { lon: number; lat: number }) => Number.isFinite(x.lon) && Number.isFinite(x.lat))).toBe(true);
  });
});

describe("the workflow through the API", () => {
  it("analyzes the demo parcel: routes by tier, escalates once, persists findings, scenarios, pro formas and Appendix C rows", async () => {
    const r = await ANALYZE(DEMO, "run-key-0001");
    expect(r.statusCode).toBe(201);
    const b = r.json();
    analysisId = b.analysisId;
    expect(b).toMatchObject({ status: "complete", findings: 30, programs: 3 });
    expect(b.costUsd).toBeLessThan(1);
    expect(b.escalations).toEqual({ haikuToSonnet: 0, sonnetToOpus: 1, rate: 0.111 }); // 1 escalation in 9 first-attempt calls (10 with the committee)
    expect(b.envelope).toMatchObject({ maxHeightFt: 75, bonusHeightFt: 20, maxFar: 5, maxFloors: 8 });
    expect(b.rejected).toEqual([{ id: "tower", violations: ["height 125 ft exceeds 95 ft"] }]);
    expect(b.scenarios.map((s: { id: string }) => s.id)).toEqual(["multifamily", "mixed-use", "mixed-use-bonus"]);
    expect(b.scenarios.every((s: { proforma: { irr: number } }) => s.proforma.irr > 0.05)).toBe(true);
    const a = (await call("GET", `/v1/analyses/${analysisId}`, VIEW, undefined, "/v1/analyses/{id}")).json();
    expect(a).toMatchObject({ status: "costed", workflowStatus: "complete", parcelId: DEMO });
    expect(a.scenarios).toHaveLength(3); expect(a.scenarios[1].massing).toHaveLength(6); expect(a.scenarios[1].proforma.sensitivity).toHaveLength(9);
    const f = (await call("GET", `/v1/analyses/${analysisId}/findings`, OP, undefined, "/v1/analyses/{id}/findings")).json().items;
    expect(f).toHaveLength(30);
    expect(f.find((x: { type: string }) => x.type === "height_bonus")).toMatchObject({ agent: "zoning-agent", confidence: 0.88 });
    const m = (await call("GET", `/v1/analyses/${analysisId}/agent-map`, OP, undefined, "/v1/analyses/{id}/agent-map")).json();
    expect(m.invocations.map((i: { agent_name: string; model_alias: string }) => `${i.agent_name}@${i.model_alias}`).sort()).toEqual(["design-scenario-agent@sonnet", "environment-agent@sonnet", "financial-agent@sonnet", "financial-agent@sonnet", "financial-agent@sonnet", "market-agent@sonnet", "mobility-agent@haiku", "parcel-agent@haiku", "zoning-agent@opus", "zoning-agent@sonnet"]);
    expect(m.summary.totalCostUsd).toBeCloseTo(b.costUsd, 5);
    expect((await call("GET", `/v1/analyses/${analysisId}/agent-map`, VIEW, undefined, "/v1/analyses/{id}/agent-map")).json().invocations).toHaveLength(10);
    expect((await call("GET", `/v1/analyses/${analysisId}/agent-map`, OTHER, undefined, "/v1/analyses/{id}/agent-map")).statusCode).toBe(404);
    expect((await call("GET", `/v1/parcels/${DEMO}/analyses`, OP, undefined, "/v1/parcels/{id}/analyses")).json().items).toHaveLength(1);
  });
  it("requires an Idempotency-Key, replays the same request, rejects a reused key with a different body", async () => {
    expect((await call("POST", `/v1/parcels/${DEMO}/analyze`, OP, {}, "/v1/parcels/{id}/analyze")).statusCode).toBe(400);
    const again = await ANALYZE(DEMO, "run-key-0001");
    expect(again.statusCode).toBe(201); expect(again.headers["idempotent-replayed"]).toBe("true"); expect(again.json().analysisId).toBe(analysisId);
    expect((await ANALYZE(DEMO, "run-key-0001", OP, { faults: [{ code: "timeout", remaining: 1 }] })).statusCode).toBe(409);
    expect((await call("GET", "/v1/costs", OP)).json().runs).toBe(1); // the replay did not add a second run
  });
  it("chaos through the API: a provider outage on the market agent gives a partial run; the committee marks the dependent assumptions unsupported", async () => {
    const r = await ANALYZE(DEMO, "run-key-chaos-1", OP, { faults: [{ code: "provider_error", agent: "market-agent", remaining: 50 }] });
    expect(r.statusCode).toBe(201);
    expect(r.json().status).toBe("partial");
    const m = (await call("GET", `/v1/analyses/${r.json().analysisId}/agent-map`, OP, undefined, "/v1/analyses/{id}/agent-map")).json();
    expect(m.invocations.filter((i: { agent_name: string }) => i.agent_name === "market-agent").every((i: { status: string }) => i.status === "failed")).toBe(true);
    expect(m.summary.retries.byError.provider_error).toBeGreaterThanOrEqual(2);
    const c = await CONVENE(r.json().analysisId, "convene-chaos-1");
    expect(c.statusCode).toBe(201);
    expect(c.json().challenges.filter((x: { verdict: string }) => x.verdict === "unsupported").length).toBeGreaterThanOrEqual(4);
  });
  it("convenes the committee on the persisted findings: 3 flagged assumptions, adjusted ranking, opus input a fraction of the raw inputs", async () => {
    const c = await CONVENE(analysisId, "convene-0001");
    expect(c.statusCode).toBe(201);
    const b = c.json();
    expect(b).toMatchObject({ unsupported: 1, weak: 2 });
    expect(b.recommendation.recommended).toBe("mixed-use");
    expect(b.recommendation.ranking.map((r: { programId: string }) => r.programId)).toEqual(["mixed-use", "multifamily", "mixed-use-bonus"]);
    expect(b.challenges.find((x: { assumptionId: string }) => x.assumptionId === "a-retail")).toMatchObject({ verdict: "unsupported" });
    expect(b.committeeInputTokens).toBeLessThan(8000);
    expect(b.invocations.map((i: { agent_name: string; model_alias: string }) => `${i.agent_name}@${i.model_alias}`)).toEqual(["investment-committee-agent@opus"]);
    const a = (await call("GET", `/v1/analyses/${analysisId}`, OP, undefined, "/v1/analyses/{id}")).json();
    expect(a.status).toBe("reviewed"); expect(a.recommendation.recommended).toBe("mixed-use"); expect(a.review).toHaveLength(7);
    const costs = (await call("GET", "/v1/costs", OP)).json();
    expect(costs.byModel.opus.calls).toBeGreaterThanOrEqual(2); // the zoning escalation and the committee
  });
  it("approval is gated on unsupported assumptions, on role and on a convened committee; the memo is exported and audited", async () => {
    const fresh = await ANALYZE(DEMO, "run-key-fresh-1");
    expect((await APPROVE(fresh.json().analysisId, "approve-0000")).statusCode).toBe(409); // not convened
    const blocked = await APPROVE(analysisId, "approve-0001");
    expect(blocked.statusCode).toBe(409); expect(blocked.json().error.code).toBe("unsupported_assumptions"); expect(blocked.json().error.details.assumptions).toEqual(["a-retail"]);
    expect((await APPROVE(analysisId, "approve-0002", VIEW, { acceptFlagged: true })).statusCode).toBe(403);
    const ok = await APPROVE(analysisId, "approve-0003", OP, { acceptFlagged: true, note: "retail pre-leasing requested" });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().memoMarkdown).toContain("# Investment committee memo: 410 Cannery St: Mixed-use recommended");
    expect(ok.json().memoMarkdown).toContain("**unsupported**"); expect(ok.json().memoMarkdown).toContain("retail pre-leasing requested");
    expect((await call("GET", `/v1/analyses/${analysisId}`, OP, undefined, "/v1/analyses/{id}")).json().status).toBe("approved");
    const audit = (await call("GET", "/v1/audit", OP)).json();
    expect(audit.chainValid).toBe(true);
    expect(audit.items.map((i: { action: string }) => i.action)).toEqual(expect.arrayContaining(["parcel.analyze", "analysis.convene", "analysis.approve"]));
    expect((await call("GET", "/v1/audit", OTHER)).json().items).toHaveLength(0);
  });
  it("simulated outage of the city store is a structured 503; trace ids propagate; 429 carries RateLimit headers", async () => {
    const o = await call("GET", "/v1/city?simulate=outage", { ...OP, traceparent: "00-0123456789abcdef0123456789abcdef-0123456789abcdef-01" }, undefined, "/v1/city");
    expect(o.statusCode).toBe(503); expect(o.json().error).toMatchObject({ code: "feed_unavailable", traceId: "0123456789abcdef0123456789abcdef" });
    expect(o.headers.traceparent).toMatch(/^00-0123456789abcdef0123456789abcdef-/);
    let last = 200, limited = false;
    for (let i = 0; i < 80 && !limited; i++) { const r = await app.inject({ method: "GET", url: "/healthz", headers: { authorization: "Bearer keystone-analyst-demo" } }); last = r.statusCode; if (last === 429) { limited = true; expect(r.headers["retry-after"]).toBeTruthy(); expect(r.headers["ratelimit-remaining"]).toBe("0"); } }
    expect(limited).toBe(true);
  });
  it("streams workflow progress over the WebSocket while an analysis and the committee run", async () => {
    await app.listen({ port: 0, host: "127.0.0.1" });
    const addr = app.server.address() as { port: number };
    const ws = new WebSocket(`ws://127.0.0.1:${addr.port}/v1/parcels/${DEMO}/stream`);
    const msgs: { type: string; stage?: string }[] = [];
    ws.on("message", (m) => msgs.push(JSON.parse(String(m))));
    await new Promise<void>((ok) => { ws.on("open", () => ok()); });
    await expect.poll(() => msgs.length).toBeGreaterThan(0);
    const r = await ANALYZE(DEMO, "run-key-ws-0001");
    await CONVENE(r.json().analysisId, "convene-ws-0001");
    await new Promise((x) => setTimeout(x, 100));
    ws.close();
    expect(msgs[0]).toEqual({ type: "hello", parcel: DEMO });
    expect(msgs.filter((m) => m.type === "progress").map((m) => m.stage)).toEqual(expect.arrayContaining(["select", "collect", "envelope", "programs", "proforma", "committee", "done"]));
    expect(msgs.at(-1)).toMatchObject({ type: "status", status: "reviewed" });
  });
});
