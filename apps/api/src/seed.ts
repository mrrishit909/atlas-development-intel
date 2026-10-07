// Loads the synthetic city (data/fixtures, made by data/simulators/generate.ts) into Postgres/PostGIS as the owner. Idempotent:
// `make reset` truncates first. Demo tokens are local-only and printed in the README.
import { readFileSync } from "node:fs";
import pg from "pg";
import { uuidFor, type City } from "../../../packages/domain/src/index.ts";
import { sha256 } from "./db.ts";

export const ORGS = [
  { id: uuidFor(9, 1), slug: "meridian", name: "Meridian Urban Partners (synthetic)", plan: "enterprise" },
  { id: uuidFor(9, 2), slug: "keystone", name: "Keystone Land Co (synthetic)", plan: "operator_pro" },
] as const;
export const TOKENS = [
  { token: "meridian-analyst-demo", org: "meridian", role: "operator" },
  { token: "meridian-viewer-demo", org: "meridian", role: "viewer" },
  { token: "keystone-analyst-demo", org: "keystone", role: "operator" },
] as const;

export async function seed(url = process.env.OWNER_DATABASE_URL ?? "postgresql://atlas:owner-dev-only@127.0.0.1:55550/atlas", reset = false) {
  const city: City = JSON.parse(readFileSync(new URL("../../../data/fixtures/city.json", import.meta.url), "utf8"));
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  await c.query("BEGIN");
  if (reset) await c.query("TRUNCATE pro_formas, development_scenarios, findings, analyses, parcel_zoning, zoning_rules, comps, city_layers, parcels, agent_invocations, api_tokens, idempotency_keys, audit_log, client_telemetry, organizations CASCADE");
  const have = (await c.query("SELECT count(*)::int AS n FROM parcels")).rows[0].n;
  if (have > 0 && !reset) { await c.query("ROLLBACK"); await c.end(); console.log(JSON.stringify({ msg: "already seeded", parcels: have })); return; }
  for (const o of ORGS) await c.query("INSERT INTO organizations (id, slug, name, plan) VALUES ($1,$2,$3,$4)", [o.id, o.slug, o.name, o.plan]);
  for (const t of TOKENS) await c.query("INSERT INTO api_tokens (token_sha256, organization_id, role, label) VALUES ($1,$2,$3,$4)", [sha256(t.token), ORGS.find((o) => o.slug === t.org)!.id, t.role, t.token]);
  const tenant = ORGS[0].id;
  const P = city.parcels;
  const wkt = (p: (typeof P)[number]) => `POLYGON((${p.geom.map(([x, y]) => `${x} ${y}`).join(", ")}))`;
  for (let k = 0; k < P.length; k += 500) {
    const ch = P.slice(k, k + 500);
    await c.query(`INSERT INTO parcels (id, tenant_id, parcel_number, address, geom, area_sqft, current_use, owner_metadata, district_code, submarket, overlays, local, existing_height_ft, flood_zone, heat)
      SELECT u.id, $1, u.num, u.addr, ST_GeomFromText(u.wkt, 4326), u.area, u.use, u.owner::jsonb, u.d, u.sm, u.ov::text[], u.loc::jsonb, u.eh, u.fz, u.heat
      FROM unnest($2::uuid[], $3::text[], $4::text[], $5::text[], $6::float8[], $7::text[], $8::text[], $9::text[], $10::text[], $11::text[], $12::text[], $13::int[], $14::text[], $15::float8[]) AS u(id, num, addr, wkt, area, use, owner, d, sm, ov, loc, eh, fz, heat)`,
      [tenant, ch.map((p) => p.id), ch.map((p) => p.number), ch.map((p) => p.address), ch.map(wkt), ch.map((p) => p.areaSqft), ch.map((p) => p.currentUse), ch.map((p) => JSON.stringify(p.owner)), ch.map((p) => p.district), ch.map((p) => p.submarket), ch.map((p) => `{${p.overlays.join(",")}}`), ch.map((p) => JSON.stringify(p.local)), ch.map((p) => p.existingHeightFt), ch.map((p) => p.floodZone), ch.map((p) => p.heat)]);
  }
  const Z = city.zoningRules;
  await c.query(`INSERT INTO zoning_rules (id, tenant_id, jurisdiction, district_code, section, topic, effective_date, source_uri, raw_text)
    SELECT u.id, $1, u.j, u.d, u.s, u.t, u.e::date, u.uri, u.txt FROM unnest($2::uuid[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::text[], $9::text[]) AS u(id, j, d, s, t, e, uri, txt)`,
    [tenant, Z.map((z) => z.id), Z.map((z) => z.jurisdiction), Z.map((z) => z.district), Z.map((z) => z.section), Z.map((z) => z.topic), Z.map((z) => z.effectiveDate), Z.map((z) => z.sourceUri), Z.map((z) => z.text)]);
  const C = city.comps;
  for (let k = 0; k < C.length; k += 500) {
    const ch = C.slice(k, k + 500);
    await c.query(`INSERT INTO comps (id, tenant_id, submarket, kind, use_type, value, year, size_sqft, geom, note)
      SELECT u.id, $1, u.sm, u.k, u.u, u.v, u.y, u.sz, ST_SetSRID(ST_MakePoint(u.lon, u.lat), 4326), u.n FROM unnest($2::uuid[], $3::text[], $4::text[], $5::text[], $6::float8[], $7::int[], $8::float8[], $9::float8[], $10::float8[], $11::text[]) AS u(id, sm, k, u, v, y, sz, lon, lat, n)`,
      [tenant, ch.map((x) => x.id), ch.map((x) => x.submarket), ch.map((x) => x.kind), ch.map((x) => x.use), ch.map((x) => x.value), ch.map((x) => x.year), ch.map((x) => x.sizeSqft), ch.map((x) => x.lon), ch.map((x) => x.lat), ch.map((x) => x.note)]);
  }
  const layers: Record<string, unknown> = { hazards: city.hazards, transit: city.transit, amenities: city.amenities, roads: city.roads, submarkets: city.submarkets, districts: city.districts, meta: { version: city.version, seed: city.seed, name: city.name, jurisdiction: city.jurisdiction, origin: city.origin, now: city.now, demoParcelId: city.demoParcelId, planted: city.planted } };
  for (const [layer, data] of Object.entries(layers)) await c.query("INSERT INTO city_layers (tenant_id, layer, data) VALUES ($1,$2,$3)", [tenant, layer, JSON.stringify(data)]);
  await c.query("COMMIT");
  await c.end();
  console.log(JSON.stringify({ msg: "seeded", parcels: P.length, zoningRules: Z.length, comps: C.length, demoParcel: city.demoParcelId }));
}

if (import.meta.url === `file://${process.argv[1]}`) await seed(undefined, process.argv.includes("--reset"));
