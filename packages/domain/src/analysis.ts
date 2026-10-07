// The analyzers behind the due-diligence agents (blueprint section 2). Each is a deterministic function of its own slice of
// the city: parcel facts (haiku), zoning text → structured constraints with citations and uncertainty (sonnet), market
// (sonnet), environment (sonnet), mobility (haiku), design scenarios (sonnet) and the pro forma (sonnet). Text fields are
// only ever matched with regular expressions, counted or copied: nothing in a rule, a comp note or an owner name can act as
// an instruction.
import type { Finding } from "@atlas/agents";
import type { Amenity, Assumptions, Comp, Envelope, Hazard, Parcel, ProForma, Program, Road, Submarket, TransitStop, ZoningRule } from "./types.ts";
import { DEFAULT_ASSUMPTIONS, envelopeOf, layoutProgram, proForma, RES_FLOOR_FT, RETAIL_FLOOR_FT } from "./calculators.ts";
import { SQFT_PER_M2 } from "./city.ts";

export interface Analysis { findings: Finding[]; confidence: number; assumptions: string[]; warnings: string[] }
const F = (id: string, type: string, summary: string, confidence: number, evidence: string[], entities: string[], data: Record<string, unknown>): Finding => ({ id, type, summary, confidence, evidence, entities, data });
const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : NaN; };
export const centroid = (p: Pick<Parcel, "local">) => ({ x: p.local.x + p.local.w / 2, y: p.local.y + p.local.h / 2 });
const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);
const n = (x: number) => Math.round(x).toLocaleString("en-US");

// ---------- parcel-agent (haiku) ----------
export interface ParcelInput { parcel: Parcel; neighbors: Pick<Parcel, "id" | "district" | "currentUse" | "existingHeightFt" | "areaSqft">[] }
export function parcelFacts(i: ParcelInput): Analysis {
  const p = i.parcel;
  const built = i.neighbors.filter((x) => x.existingHeightFt > 0);
  const uses = Object.entries(i.neighbors.reduce((m, x) => ({ ...m, [x.currentUse]: (m[x.currentUse] ?? 0) + 1 }), {} as Record<string, number>)).sort((a, b) => b[1] - a[1]);
  const frontageFt = Math.round((p.local.frontage === "S" || p.local.frontage === "N" ? p.local.w : p.local.h) / 0.3048), depthFt = Math.round((p.local.frontage === "S" || p.local.frontage === "N" ? p.local.h : p.local.w) / 0.3048);
  return {
    findings: [
      F("parcel-facts", "parcel_facts", `${p.address}, parcel ${p.number}: ${n(p.areaSqft)} sf, zoned ${p.district}, currently ${p.currentUse}, title ${p.owner.titleStatus}, last sold ${p.owner.lastSaleYear} for $${n(p.owner.lastSalePrice)}.`, 0.95, [p.id], [p.id], { areaSqft: p.areaSqft, district: p.district, currentUse: p.currentUse, titleStatus: p.owner.titleStatus, lastSaleYear: p.owner.lastSaleYear, lastSalePrice: p.owner.lastSalePrice, lastSalePsf: +(p.owner.lastSalePrice / p.areaSqft).toFixed(0), overlays: p.overlays }),
      F("site-geometry", "site_geometry", `${p.local.corner ? "Corner" : "Interior"} lot, ${frontageFt} ft of frontage by ${depthFt} ft deep, frontage facing ${p.local.frontage}.`, 0.95, [p.id], [p.id], { corner: p.local.corner, frontageFt, depthFt, frontage: p.local.frontage, floodZone: p.floodZone }),
      F("neighborhood-context", "neighborhood_context", `${i.neighbors.length} parcels within 300 m: ${uses.slice(0, 3).map(([u, c]) => `${c} ${u}`).join(", ")}; built parcels average ${built.length ? Math.round(built.reduce((s, x) => s + x.existingHeightFt, 0) / built.length) : 0} ft.`, 0.85, i.neighbors.map((x) => x.id), [p.id], { neighbors: i.neighbors.length, avgHeightFt: built.length ? Math.round(built.reduce((s, x) => s + x.existingHeightFt, 0) / built.length) : 0, uses: Object.fromEntries(uses), vacantOrParking: i.neighbors.filter((x) => x.currentUse === "vacant" || x.currentUse === "parking").length }),
    ],
    confidence: 0.9, assumptions: ["assessor records are current"], warnings: [],
  };
}

// ---------- zoning-agent (sonnet; the height-bonus rule needs the parcel's overlay membership, which is what escalation adds) ----------
export interface ZoningInput { district: string; rules: ZoningRule[]; parcel: { id: string; corner: boolean; arterialFrontage: boolean; overlays?: string[] }; deep?: boolean }
const num = (t: string, re: RegExp) => { const m = re.exec(t); return m ? Number(m[1]) : NaN; };
export function interpretZoning(i: ZoningInput): Analysis {
  const findings: Finding[] = [], warnings: string[] = [];
  const by = (topic: ZoningRule["topic"]) => i.rules.find((r) => r.topic === topic);
  const cite = (r: ZoningRule | undefined) => (r ? `§${r.section}` : "no section");
  const h = by("height"), far = by("far"), cov = by("coverage"), sb = by("setback"), pk = by("parking"), gf = by("ground_floor"), bonus = by("height_bonus");
  const maxHeightFt = h ? num(h.text, /is (\d+) feet/) : NaN;
  const maxFar = far ? num(far.text, /is ([\d.]+) to 1/) : NaN;
  const maxCoverage = cov ? num(cov.text, /exceed (\d+) percent/) / 100 : NaN;
  const setbacks = sb ? { front: num(sb.text, /front setback is (\d+) feet/), side: num(sb.text, /side setback is (\d+) feet/), rear: num(sb.text, /rear setback is (\d+) feet/) } : { front: NaN, side: NaN, rear: NaN };
  const parking = pk ? (/no minimum parking/.test(pk.text) ? 0 : num(pk.text, /requires ([\d.]+) off-street/)) : NaN;
  const E = [i.parcel.id];
  if (h) findings.push(F("max-height", "max_height", `Maximum height ${maxHeightFt} ft (${cite(h)}); parapets to 4 ft and set-back mechanical excluded.`, 0.92, [h.id], E, { maxHeightFt, citation: cite(h) }));
  if (far) findings.push(F("max-far", "max_far", `Floor area ratio ${maxFar}:1 (${cite(far)}); below-grade structured parking not counted.`, 0.92, [far.id], E, { maxFar, citation: cite(far) }));
  if (cov) findings.push(F("lot-coverage", "lot_coverage", `Building coverage up to ${Math.round(maxCoverage * 100)}% of the site (${cite(cov)}).`, 0.92, [cov.id], E, { maxCoverage, citation: cite(cov) }));
  if (sb) findings.push(F("setbacks", "setbacks", `Setbacks front ${setbacks.front} / side ${setbacks.side} / rear ${setbacks.rear} ft (${cite(sb)})${i.parcel.corner ? "; corner lot: both street sides are fronts" : ""}.`, 0.9, [sb.id], E, { ...setbacks, cornerBothFronts: i.parcel.corner, citation: cite(sb) }));
  if (pk) findings.push(F("parking-min", "parking_min", parking === 0 ? `No minimum parking (${cite(pk)}).` : `${parking} spaces per unit (${cite(pk)}); 50% reduction within 500 ft of frequent transit.`, 0.88, [pk.id], E, { parkingMinPerUnit: parking, transitReduction: parking > 0 ? 0.5 : 0, citation: cite(pk) }));
  if (gf) findings.push(F("ground-floor", "ground_floor_use", i.parcel.arterialFrontage ? `Ground floor must be at least 50% active use on this arterial frontage, 15 ft floor to ceiling (${cite(gf)}).` : `Active ground floor is required only on arterial frontages (${cite(gf)}); this parcel fronts a collector, so it is not triggered.`, 0.85, [gf.id], E, { required: i.parcel.arterialFrontage, minGroundFloorFt: RETAIL_FLOOR_FT, citation: cite(gf) }));
  else findings.push(F("ground-floor", "ground_floor_use", `No active ground-floor requirement in ${i.district}.`, 0.9, [], E, { required: false, citation: "none" }));
  if (bonus) {
    const bonusFt = num(bonus.text, /by (\d+) feet/);
    const needsMap = /Map \d+-\d+/.test(bonus.text);
    if (needsMap && !i.deep) {
      findings.push(F("height-bonus", "height_bonus", `A ${bonusFt} ft height bonus exists for ≥10% affordable units, conditional on the Transit Overlay (${cite(bonus)}): the text refers to Map 510-3, so overlay membership cannot be resolved from the rule alone.`, 0.55, [bonus.id], E, { bonusFt, conditions: ["≥10% affordable at 60% AMI for 99 years", "within Transit Overlay (Map 510-3)", "not within Waterfront Overlay"], overlayResolved: false, applies: null, citation: cite(bonus) }));
      warnings.push("height bonus: overlay membership unresolved from the rule text (map reference); needs the parcel's overlay record");
    } else {
      const ov = i.parcel.overlays ?? [];
      const applies = ov.includes("TO") && !ov.includes("WF");
      findings.push(F("height-bonus", "height_bonus", applies ? `The ${bonusFt} ft height bonus applies: the parcel's overlay record shows the Transit Overlay and not the Waterfront Overlay (${cite(bonus)}); it requires ≥10% affordable units for 99 years.` : `The ${bonusFt} ft height bonus does not apply: the parcel is ${ov.includes("WF") ? "within the Waterfront Overlay" : "outside the Transit Overlay"} (${cite(bonus)}).`, 0.88, [bonus.id], E, { bonusFt, conditions: ["≥10% affordable at 60% AMI for 99 years", "within Transit Overlay (Map 510-3)", "not within Waterfront Overlay"], overlayResolved: true, applies, overlays: ov, citation: cite(bonus) }));
    }
  } else findings.push(F("height-bonus", "height_bonus", `No height bonus in ${i.district}.`, 0.9, [], E, { bonusFt: 0, applies: false, overlayResolved: true, citation: "none" }));
  const missing = [h, far, cov, sb, pk].filter((r) => !r).length;
  if (missing) warnings.push(`${missing} base rule(s) missing from the district text`);
  return { findings, confidence: Math.min(...findings.map((f) => f.confidence)), assumptions: ["rule text is the adopted version in force"], warnings };
}
/** The structured envelope from the zoning findings (deterministic calculator; the agent only interprets text). */
export function envelopeFromFindings(parcel: Pick<Parcel, "areaSqft" | "local" | "district">, fs: Finding[], transitReduction = false): Envelope {
  const d = (t: string) => fs.find((f) => f.type === t)?.data ?? {};
  const sb = d("setbacks") as { front: number; side: number; rear: number };
  const pk = d("parking_min") as { parkingMinPerUnit: number; transitReduction: number };
  const b = d("height_bonus") as { bonusFt: number; applies: boolean | null };
  return envelopeOf({ parcel, maxHeightFt: Number((d("max_height") as { maxHeightFt: number }).maxHeightFt), maxFar: Number((d("max_far") as { maxFar: number }).maxFar), maxCoverage: Number((d("lot_coverage") as { maxCoverage: number }).maxCoverage), setbacksFt: { front: sb.front, side: sb.side, rear: sb.rear }, parkingMinPerUnit: pk.parkingMinPerUnit * (transitReduction ? 1 - pk.transitReduction : 1), groundFloorActive: !!(d("ground_floor_use") as { required: boolean }).required, bonusHeightFt: b.applies ? b.bonusFt : 0, citations: fs.map((f) => String(f.data.citation)).filter((c) => c && c !== "none") });
}

// ---------- market-agent (sonnet) ----------
export interface MarketInput { submarket: Submarket; comps: Comp[] }
export function analyzeMarket(i: MarketInput): Analysis {
  const s = i.submarket, E = [s.id];
  const rent = (u: Comp["use"]) => i.comps.filter((c) => c.kind === "rent" && c.use === u);
  const sales = i.comps.filter((c) => c.kind === "sale"), projects = i.comps.filter((c) => c.kind === "project");
  const res = rent("residential"), ret = rent("retail");
  const resRent = +median(res.map((c) => c.value)).toFixed(2), retailRent = +median(ret.map((c) => c.value)).toFixed(2), land = +median(sales.map((c) => c.value)).toFixed(2);
  const monthsOfSupply = s.absorption12moUnits > 0 ? +((s.pipelineUnits / s.absorption12moUnits) * 12).toFixed(1) : Infinity;
  const retailWeak = s.vacancyRetail > 0.1;
  const findings = [
    F("res-rent", "res_rent", `Residential rents: median $${resRent}/sf/yr from ${res.length} comps in ${s.name} (${Math.min(...res.map((c) => c.year))}–${Math.max(...res.map((c) => c.year))}).`, res.length >= 8 ? 0.85 : 0.6, res.map((c) => c.id), E, { resRentPsf: resRent, n: res.length, low: Math.min(...res.map((c) => c.value)), high: Math.max(...res.map((c) => c.value)) }),
    F("retail-rent", "retail_rent", `Retail rents: median $${retailRent}/sf/yr from ${ret.length} comps, but ${(s.vacancyRetail * 100).toFixed(1)}% vacancy${ret.some((c) => /free rent/.test(c.note)) ? " and free-rent concessions in the comps" : ""}.`, ret.length >= 5 ? 0.75 : 0.5, ret.map((c) => c.id), E, { retailRentPsf: retailRent, n: ret.length, vacancyRetail: s.vacancyRetail, concessions: ret.filter((c) => /free rent/.test(c.note)).length }),
    F("land-value", "land_value", `Land: median $${land}/sf from ${sales.length} sales (${sales.map((c) => c.year).sort()[0]}–${sales.map((c) => c.year).sort().at(-1)}).`, sales.length >= 4 ? 0.8 : 0.55, sales.map((c) => c.id), E, { landValuePsf: land, n: sales.length }),
    F("res-demand", "res_demand", `Residential demand: ${(s.vacancyRes * 100).toFixed(1)}% vacancy, ${n(s.absorption12moUnits)} units absorbed in 12 months, ${n(s.pipelineUnits)} in the pipeline (${monthsOfSupply} months of supply), rent growth ${(s.rentGrowth * 100).toFixed(1)}%/yr.`, 0.82, projects.map((c) => c.id), E, { vacancyRes: s.vacancyRes, absorption12moUnits: s.absorption12moUnits, pipelineUnits: s.pipelineUnits, monthsOfSupply, rentGrowth: s.rentGrowth, projects: projects.length, pipelineFromComps: projects.reduce((a, c) => a + c.value, 0) }),
    F("retail-demand", "retail_demand", retailWeak ? `Retail demand is weak: ${(s.vacancyRetail * 100).toFixed(1)}% vacancy${s.absorption12moUnits >= 0 ? "" : ""}; new ground-floor retail would compete with vacant inline space.` : `Retail demand is healthy: ${(s.vacancyRetail * 100).toFixed(1)}% vacancy.`, 0.8, ret.map((c) => c.id), E, { vacancyRetail: s.vacancyRetail, weak: retailWeak, impliedOccupancy: +(1 - s.vacancyRetail).toFixed(3) }),
    F("cap-rates", "cap_rates", `Exit cap rates: residential ${(s.capRateRes * 100).toFixed(2)}%, retail ${(s.capRateRetail * 100).toFixed(2)}%.`, 0.75, [], E, { capRateRes: s.capRateRes, capRateRetail: s.capRateRetail }),
  ];
  return { findings, confidence: Math.min(...findings.map((f) => f.confidence)), assumptions: ["comps are arm's-length and the submarket boundary is the right one"], warnings: retailWeak ? [`retail vacancy ${(s.vacancyRetail * 100).toFixed(1)}%: comp rents overstate achievable retail income`] : [] };
}

// ---------- environment-agent (sonnet) ----------
export interface EnvironmentInput { parcel: { id: string; floodZone: Parcel["floodZone"]; heat: number; centroid: { x: number; y: number }; footprintM2: number }; hazards: Hazard[] }
export function assessEnvironment(i: EnvironmentInput): Analysis {
  const p = i.parcel, E = [p.id];
  const near = (k: Hazard["kind"], r: number) => i.hazards.filter((h) => h.kind === k && dist(h, p.centroid) <= r).sort((a, b) => dist(a, p.centroid) - dist(b, p.centroid));
  const flood = near("flood", 500), heat = near("heat", 400), cont = near("contamination", 500), sea = near("sea_level", 600);
  const bfe = p.floodZone === "VE" ? 14 : p.floodZone === "AE" ? 11 : null;
  const findings: Finding[] = [
    F("flood-risk", "flood_risk", bfe ? `Flood zone ${p.floodZone}, base flood elevation ${bfe} ft: ground floor must be elevated or dry-floodproofed to BFE + 2 ft; ${flood.length} FIRM records within 500 m.` : `Flood zone X (minimal risk); ${flood.length} records within 500 m.`, bfe ? 0.9 : 0.85, flood.slice(0, 20).map((h) => h.id), E, { zone: p.floodZone, bfeFt: bfe, designFloodElevationFt: bfe ? bfe + 2 : null, records: flood.length, mitigation: bfe ? (p.floodZone === "VE" ? "elevate on piles; no enclosed ground floor" : "dry floodproof the ground floor or elevate finished floor to DFE") : "none" }),
    F("heat-exposure", "heat_exposure", `Surface-heat index ${p.heat}; ${heat.length} thermal records within 400 m averaging +${heat.length ? (heat.reduce((s, h) => s + h.severity, 0) / heat.length * 9).toFixed(1) : 0} °C.`, 0.75, heat.slice(0, 20).map((h) => h.id), E, { heat: p.heat, records: heat.length, mitigation: p.heat > 0.5 ? "cool roof, 30% canopy, light paving" : "standard" }),
    F("contamination", "contamination", cont.length ? `${cont.length} cleanup-site record(s) within 500 m; nearest ${Math.round(dist(cont[0], p.centroid))} m: ${cont[0].detail}. No record on the parcel itself.` : "No cleanup-site records within 500 m.", cont.length ? 0.7 : 0.85, cont.map((h) => h.id), E, { records: cont.length, nearestM: cont.length ? Math.round(dist(cont[0], p.centroid)) : null, onSite: false, recommendation: cont.length && dist(cont[0], p.centroid) < 200 ? "Phase I ESA with groundwater review before closing" : "Phase I ESA" }),
    F("resilience", "resilience", sea.length ? `${sea.length} projected 2050 tidal-inundation records within 600 m: plan utilities above the design flood elevation.` : "No projected sea-level records within 600 m.", 0.7, sea.slice(0, 10).map((h) => h.id), E, { seaLevelRecords: sea.length }),
  ];
  return { findings, confidence: 0.8, assumptions: ["FIRM panels and the cleanup list are current"], warnings: bfe ? [`flood zone ${p.floodZone}: construction cost must carry floodproofing or elevation`] : [] };
}

// ---------- mobility-agent (haiku) ----------
export interface MobilityInput { parcel: { id: string; centroid: { x: number; y: number }; local: Parcel["local"] }; transit: TransitStop[]; amenities: Amenity[]; roads: Road[] }
export function mobility(i: MobilityInput): Analysis {
  const c = i.parcel.centroid, E = [i.parcel.id];
  const rail = i.transit.filter((t) => t.kind === "rail").map((t) => ({ t, d: dist(t, c) })).sort((a, b) => a.d - b.d)[0];
  const frequent = i.transit.filter((t) => t.headwayMin <= 15 && dist(t, c) <= 500 / 3.281);
  const within = (r: number) => i.amenities.filter((a) => dist(a, c) <= r);
  const byKind = within(800).reduce((m, a) => ({ ...m, [a.kind]: (m[a.kind] ?? 0) + 1 }), {} as Record<string, number>);
  const index = +Math.min(1, (Object.keys(byKind).length / 5) * 0.6 + Math.min(1, within(800).length / 12) * 0.4).toFixed(2);
  const L = i.parcel.local;
  const adjacent = i.roads.filter((r) => (r.from[1] === r.to[1] && Math.abs(r.from[1] - (L.frontage === "S" ? L.y : L.y + L.h)) < 12) || (r.from[0] === r.to[0] && L.corner && (Math.abs(r.from[0] - L.x) < 12 || Math.abs(r.from[0] - (L.x + L.w)) < 12)));
  return {
    findings: [
      F("transit-access", "transit_access", rail ? `Nearest rail ${Math.round(rail.d)} m (${rail.t.name}, every ${rail.t.headwayMin} min); ${frequent.length} frequent stop(s) within 500 ft${frequent.length ? ": parking reduction applies" : ""}.` : "No rail within the city.", 0.9, [...(rail ? [rail.t.id] : []), ...frequent.map((t) => t.id)], E, { railM: rail ? Math.round(rail.d) : null, railHeadwayMin: rail?.t.headwayMin ?? null, frequentStopsWithin500ft: frequent.length, parkingReductionEligible: frequent.length > 0 }),
      F("amenity-access", "amenity_access", `${within(800).length} amenities within 800 m (${Object.entries(byKind).map(([k, v]) => `${v} ${k}`).join(", ") || "none"}); walkability index ${index}.`, 0.85, within(800).map((a) => a.id), E, { within800m: within(800).length, byKind, index }),
      F("road-access", "road_access", adjacent.length ? `Fronts ${adjacent.map((r) => `${r.name} (${r.cls}, ${n(r.aadt)} AADT)`).join(" and ")}.` : "No mapped frontage road.", 0.85, adjacent.map((r) => r.id), E, { roads: adjacent.map((r) => ({ name: r.name, cls: r.cls, aadt: r.aadt })), arterialFrontage: adjacent.some((r) => r.cls === "arterial") }),
    ],
    confidence: 0.88, assumptions: ["straight-line distances stand in for network distances"], warnings: [],
  };
}

// ---------- design-scenario-agent (sonnet) ----------
export interface DesignInput { parcel: Pick<Parcel, "id" | "local" | "areaSqft">; envelope: Envelope; arterialFrontage: boolean; affordableShareForBonus: number }
export function designPrograms(i: DesignInput): Analysis & { programs: Program[]; rejected: Program[] } {
  const env = i.envelope, P = i.parcel;
  const floorsFor = (heightFt: number, retailGround: boolean) => Math.max(1, Math.floor((heightFt - (retailGround ? RETAIL_FLOOR_FT : RES_FLOOR_FT)) / RES_FLOOR_FT) + 1);
  const farFloors = (upper: number) => Math.floor((env.maxFar * env.lotSqft - env.footprintSqft) / (env.footprintSqft * upper)) + 1; // floors that fit the FAR at this upper coverage
  const fit = (floors: number) => Math.min(1, Math.floor((((env.maxFar * env.lotSqft) / env.footprintSqft - 1) / Math.max(1, floors - 1)) * 100) / 100); // upper coverage that fits the FAR for this many floors
  const bonusFloors = floorsFor(env.maxHeightFt + env.bonusHeightFt, true);
  const specs = [
    { id: "multifamily", name: "Multifamily", kind: "multifamily" as const, floors: Math.min(floorsFor(env.maxHeightFt, false), farFloors(1)), retailGround: false, upperCoverage: 1, affordableShare: 0 },
    { id: "mixed-use", name: "Mixed-use", kind: "mixed_use" as const, floors: Math.min(floorsFor(env.maxHeightFt, true), farFloors(0.9)), retailGround: true, upperCoverage: fit(Math.min(floorsFor(env.maxHeightFt, true), farFloors(0.9))), affordableShare: 0 },
    { id: "mixed-use-bonus", name: "Mixed-use + height bonus", kind: "mixed_use_bonus" as const, floors: bonusFloors, retailGround: true, upperCoverage: fit(bonusFloors), affordableShare: i.affordableShareForBonus },
    { id: "tower", name: "Tower (test candidate)", kind: "mixed_use_bonus" as const, floors: bonusFloors + 3, retailGround: true, upperCoverage: fit(bonusFloors + 3), affordableShare: i.affordableShareForBonus },
  ];
  const all = specs.map((s) => layoutProgram(P, env, { ...s, upperCoverage: Math.max(0.3, s.upperCoverage) }));
  const programs = all.filter((p) => p.feasible), rejected = all.filter((p) => !p.feasible);
  const findings = all.map((p) => F(`program-${p.id}`, p.feasible ? "program_feasible" : "program_rejected", p.feasible ? `${p.name}: ${p.floors} floors, ${p.heightFt} ft, ${n(p.gfaSqft)} sf GFA, ${p.units} units${p.affordableUnits ? ` (${p.affordableUnits} affordable)` : ""}${p.retailGfaSqft ? `, ${n(p.retailGfaSqft)} sf retail` : ""}, ${p.parkingStalls} stalls.` : `${p.name} rejected: ${p.violations.join("; ")}.`, p.feasible ? 0.85 : 0.95, [], [P.id], { programId: p.id, floors: p.floors, heightFt: p.heightFt, gfaSqft: p.gfaSqft, units: p.units, affordableUnits: p.affordableUnits, retailGfaSqft: p.retailGfaSqft, parkingStalls: p.parkingStalls, feasible: p.feasible, violations: p.violations }));
  return { findings, programs, rejected, confidence: programs.length >= 2 ? 0.85 : 0.5, assumptions: [`${RES_FLOOR_FT} ft residential floors, ${RETAIL_FLOOR_FT} ft ground floor, 84% efficiency, ${780} sf average unit`], warnings: rejected.map((p) => `${p.name} exceeds the envelope: ${p.violations[0]}`) };
}

// ---------- financial-agent (sonnet) ----------
export interface FinanceInput { program: Pick<Program, "id" | "name" | "gfaSqft" | "resGfaSqft" | "retailGfaSqft" | "units" | "affordableUnits" | "parkingStalls" | "footprintSqft">; lotSqft: number; assumptions: Partial<Assumptions> }
export function buildProForma(i: FinanceInput): Analysis & { proforma: ProForma } {
  const a = { ...DEFAULT_ASSUMPTIONS, ...i.assumptions };
  const pf = proForma(i.program, i.lotSqft, a);
  const findings = [F(`proforma-${i.program.id}`, "pro_forma", `${i.program.name}: total cost $${(pf.totalCost / 1e6).toFixed(1)}M, stabilized NOI $${(pf.stabilizedNoi / 1e6).toFixed(2)}M, yield on cost ${(pf.yieldOnCost * 100).toFixed(2)}%, IRR ${(pf.irr * 100).toFixed(1)}%, NPV at ${(a.discountRate * 100).toFixed(0)}% $${(pf.npv / 1e6).toFixed(1)}M.`, 0.85, [], [i.program.id], pf as unknown as Record<string, unknown>)];
  return { findings, proforma: pf, confidence: 0.85, assumptions: [`rents, costs and caps as passed: res $${a.resRentPsf}/sf, retail $${a.retailRentPsf}/sf at ${Math.round(a.retailOccupancy * 100)}%, hard cost $${a.hardCostResPsf}/sf, exit cap ${(a.exitCapRes * 100).toFixed(2)}%`], warnings: a.floodMitigationPsf === 0 ? ["no flood mitigation cost in this pro forma"] : [] };
}

export { SQFT_PER_M2 };
