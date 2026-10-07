// Deterministic calculators (blueprint section 2: "deterministic zoning/financial calculators"). No agent reasons about
// arithmetic: the zoning envelope, program massing and the pro forma are plain functions with unit tests and a spreadsheet
// parity fixture. Agents interpret inputs and call these.
import type { Assumptions, Envelope, MassBox, Parcel, ProForma, Program, Use } from "./types.ts";
import { DISTRICT_PARAMS, SQFT_PER_M2 } from "./city.ts";

const FT = 0.3048;
export const RES_FLOOR_FT = 11, RETAIL_FLOOR_FT = 15, AVG_UNIT_SQFT = 780;

// ---------- zoning envelope ----------
export interface EnvelopeInput { parcel: Pick<Parcel, "areaSqft" | "local" | "district">; maxHeightFt: number; maxFar: number; maxCoverage: number; setbacksFt: { front: number; side: number; rear: number }; parkingMinPerUnit: number; groundFloorActive: boolean; bonusHeightFt: number; citations: string[] }

export function envelopeOf(i: EnvelopeInput): Envelope {
  const { w, h, corner } = i.parcel.local;
  const sides = corner ? i.setbacksFt.front : i.setbacksFt.side; // a corner lot has two fronts
  const fw = Math.max(0, w - (i.setbacksFt.side + sides) * FT), fh = Math.max(0, h - (i.setbacksFt.front + i.setbacksFt.rear) * FT);
  const footprint = Math.min(fw * fh * SQFT_PER_M2, i.maxCoverage * i.parcel.areaSqft);
  const height = i.maxHeightFt + i.bonusHeightFt;
  const floors = Math.max(0, Math.floor((height - (i.groundFloorActive ? RETAIL_FLOOR_FT : 0)) / RES_FLOOR_FT) + (i.groundFloorActive ? 1 : 0));
  return {
    lotSqft: i.parcel.areaSqft, setbacksFt: i.setbacksFt, footprintSqft: Math.round(footprint), maxCoverage: i.maxCoverage, maxHeightFt: i.maxHeightFt, bonusHeightFt: i.bonusHeightFt, maxFar: i.maxFar,
    maxGfaSqft: Math.round(Math.min(i.maxFar * i.parcel.areaSqft, footprint * floors)), maxFloors: floors, parkingMinPerUnit: i.parkingMinPerUnit, groundFloorActive: i.groundFloorActive, citations: i.citations,
  };
}

/** The district's envelope straight from the parameter table (what the zoning agent should arrive at from the text). */
export function tableEnvelope(parcel: Pick<Parcel, "areaSqft" | "local" | "district">, bonus = false): Envelope {
  const p = DISTRICT_PARAMS[parcel.district];
  return envelopeOf({ parcel, maxHeightFt: p.maxHeight, maxFar: p.far, maxCoverage: p.coverage, setbacksFt: { front: p.setbacks[0], side: p.setbacks[1], rear: p.setbacks[2] }, parkingMinPerUnit: p.parking, groundFloorActive: p.groundFloor, bonusHeightFt: bonus && p.bonus ? p.bonus : 0, citations: [] });
}

// ---------- programs and massing ----------
/** Lay out a program inside the envelope: a full-footprint podium (ground floor) and residential floors above with the
 *  given coverage of the footprint, pulled toward the frontage. Returns violations instead of clamping, so an infeasible
 *  candidate is visible as such (section 16: the scenario agent may not exceed the structured constraints). */
export function layoutProgram(parcel: Pick<Parcel, "local" | "areaSqft">, env: Envelope, spec: { id: string; name: string; kind: Program["kind"]; floors: number; retailGround: boolean; upperCoverage: number; affordableShare: number; heightOverrideFt?: number }): Program {
  const { w, h } = parcel.local;
  const fwM = Math.sqrt(env.footprintSqft / SQFT_PER_M2 * (w / h)), fhM = env.footprintSqft / SQFT_PER_M2 / fwM;
  const x0 = parcel.local.x + (w - fwM) / 2, y0 = parcel.local.y + (parcel.local.frontage === "S" ? 0 : h - fhM) + (parcel.local.frontage === "S" ? 0 : 0);
  const massing: MassBox[] = [];
  let z = 0, gfa = 0, resGfa = 0, retailGfa = 0;
  const groundUse: Use = spec.retailGround ? "retail" : "residential";
  const groundH = spec.retailGround ? RETAIL_FLOOR_FT : RES_FLOOR_FT;
  massing.push({ x: x0, y: y0, w: fwM, d: fhM, z, h: groundH * FT, use: groundUse });
  z += groundH * FT; gfa += env.footprintSqft; if (spec.retailGround) retailGfa += env.footprintSqft; else resGfa += env.footprintSqft;
  const uw = fwM * Math.sqrt(spec.upperCoverage), ud = fhM * Math.sqrt(spec.upperCoverage);
  for (let f = 1; f < spec.floors; f++) {
    massing.push({ x: x0 + (fwM - uw) / 2, y: y0, w: uw, d: ud, z, h: RES_FLOOR_FT * FT, use: "residential" });
    z += RES_FLOOR_FT * FT; const a = env.footprintSqft * spec.upperCoverage; gfa += a; resGfa += a;
  }
  const heightFt = spec.heightOverrideFt ?? Math.round(z / FT);
  const units = Math.floor((resGfa * 0.84) / AVG_UNIT_SQFT);
  const affordableUnits = Math.ceil(units * spec.affordableShare);
  const parkingStalls = Math.ceil(units * env.parkingMinPerUnit);
  const violations: string[] = [];
  const maxH = env.maxHeightFt + (spec.kind === "mixed_use_bonus" ? env.bonusHeightFt : 0);
  if (heightFt > maxH) violations.push(`height ${heightFt} ft exceeds ${maxH} ft`);
  if (gfa > env.maxFar * env.lotSqft + 1) violations.push(`GFA ${Math.round(gfa).toLocaleString("en-US")} sf exceeds FAR ${env.maxFar} × lot (${Math.round(env.maxFar * env.lotSqft).toLocaleString("en-US")} sf)`);
  if (env.footprintSqft > env.maxCoverage * env.lotSqft + 1) violations.push(`coverage exceeds ${Math.round(env.maxCoverage * 100)}%`);
  if (env.groundFloorActive && !spec.retailGround) violations.push("ground floor must be in active use on an arterial frontage");
  if (spec.kind === "mixed_use_bonus" && spec.affordableShare < 0.1) violations.push("height bonus requires ≥ 10% affordable units");
  if (spec.kind === "mixed_use_bonus" && env.bonusHeightFt === 0) violations.push("height bonus not available on this site");
  return { id: spec.id, name: spec.name, kind: spec.kind, floors: spec.floors, heightFt, footprintSqft: env.footprintSqft, gfaSqft: Math.round(gfa), resGfaSqft: Math.round(resGfa), retailGfaSqft: Math.round(retailGfa), units, affordableUnits, parkingStalls, massing, feasible: violations.length === 0, violations };
}

// ---------- pro forma ----------
export function npv(rate: number, cashflows: number[]) { return cashflows.reduce((s, c, t) => s + c / (1 + rate) ** t, 0); }
/** IRR by bisection on [-0.99, 10]; NaN when the cash flows never change sign. */
export function irr(cashflows: number[]) {
  if (!cashflows.some((c) => c < 0) || !cashflows.some((c) => c > 0)) return NaN;
  let lo = -0.99, hi = 10;
  if (npv(lo, cashflows) * npv(hi, cashflows) > 0) return NaN;
  for (let i = 0; i < 200; i++) { const mid = (lo + hi) / 2; if (npv(lo, cashflows) * npv(mid, cashflows) <= 0) hi = mid; else lo = mid; }
  return (lo + hi) / 2;
}

export const DEFAULT_ASSUMPTIONS: Assumptions = {
  resRentPsf: 40, retailRentPsf: 33, resOccupancy: 0.95, retailOccupancy: 0.92,
  hardCostResPsf: 230, hardCostRetailPsf: 190, parkingCostPerStall: 38_000, softCostPct: 0.22, contingencyPct: 0.05, financingPct: 0.06,
  landValuePsf: 118, opexPctRes: 0.35, opexPctRetail: 0.06, rentGrowth: 0.028, exitCapRes: 0.0525, exitCapRetail: 0.0675, discountRate: 0.07,
  holdYears: 7, floodMitigationPsf: 0, efficiency: 0.84, affordableDiscount: 0.4,
};

/** Annual cash flows: construction over years 0–1, lease-up in year 2 (40% of stabilized NOI), stabilized from year 3 growing
 *  with rents, sale at the end of the hold at the exit cap on the following year's NOI less 2% selling cost. */
export function proForma(program: Pick<Program, "id" | "gfaSqft" | "resGfaSqft" | "retailGfaSqft" | "units" | "affordableUnits" | "parkingStalls" | "footprintSqft">, lotSqft: number, a: Assumptions): ProForma {
  const landCost = lotSqft * a.landValuePsf;
  const hardCost = program.resGfaSqft * a.hardCostResPsf + program.retailGfaSqft * a.hardCostRetailPsf + program.parkingStalls * a.parkingCostPerStall + program.footprintSqft * a.floodMitigationPsf;
  const softCost = hardCost * a.softCostPct, contingency = hardCost * a.contingencyPct;
  const financing = (landCost + hardCost + softCost + contingency) * a.financingPct;
  const totalCost = landCost + hardCost + softCost + contingency + financing;
  const resNra = program.resGfaSqft * a.efficiency, retailNra = program.retailGfaSqft * 0.9;
  const affordableShare = program.units ? program.affordableUnits / program.units : 0;
  const resRent = a.resRentPsf * (1 - affordableShare * a.affordableDiscount);
  const egiRes = resNra * resRent * a.resOccupancy, egiRetail = retailNra * a.retailRentPsf * a.retailOccupancy;
  const egi = egiRes + egiRetail, opex = egiRes * a.opexPctRes + egiRetail * a.opexPctRetail;
  const noi = egi - opex;
  const cf: number[] = [-(landCost + totalCost * 0.35), -(totalCost * 0.5), -(totalCost * 0.15 - landCost) + noi * 0.4];
  for (let y = 3; y <= a.holdYears; y++) cf.push(noi * (1 + a.rentGrowth) ** (y - 3));
  const noiNext = noi * (1 + a.rentGrowth) ** (a.holdYears - 2);
  const blendedCap = egi ? (egiRes * a.exitCapRes + egiRetail * a.exitCapRetail) / egi : a.exitCapRes;
  const exitValue = (noiNext / blendedCap) * 0.98;
  cf[cf.length - 1] += exitValue;
  const r2 = (x: number) => +x.toFixed(4);
  const base = { landCost, hardCost, softCost, contingency, financing, totalCost, egi, opex, stabilizedNoi: noi, exitValue };
  const yoc = noi / totalCost;
  const sens = (rentPct: number, costPct: number) => proFormaCore({ ...a, resRentPsf: a.resRentPsf * (1 + rentPct), retailRentPsf: a.retailRentPsf * (1 + rentPct), hardCostResPsf: a.hardCostResPsf * (1 + costPct), hardCostRetailPsf: a.hardCostRetailPsf * (1 + costPct) }, program, lotSqft);
  return {
    programId: program.id, assumptions: a, ...Object.fromEntries(Object.entries(base).map(([k, v]) => [k, Math.round(v)])) as typeof base,
    yieldOnCost: r2(yoc), irr: r2(irr(cf)), npv: Math.round(npv(a.discountRate, cf)), equityMultiple: r2(cf.filter((c) => c > 0).reduce((s, c) => s + c, 0) / -cf.filter((c) => c < 0).reduce((s, c) => s + c, 0)), cashflows: cf.map((c) => Math.round(c)),
    sensitivity: [-0.1, 0, 0.1].flatMap((rp) => [-0.1, 0, 0.1].map((cp) => { const s = sens(rp, cp); return { rentPct: rp, costPct: cp, irr: r2(s.irr), yieldOnCost: r2(s.yoc) }; })),
    capSensitivity: [-0.005, 0, 0.005].map((d) => ({ exitCapRes: r2(a.exitCapRes + d), irr: r2(proFormaCore({ ...a, exitCapRes: a.exitCapRes + d, exitCapRetail: a.exitCapRetail + d }, program, lotSqft).irr) })),
  };
}
/** The same arithmetic without the sensitivity grid (used by the grid itself and by the committee's adjusted cases). */
export function proFormaCore(a: Assumptions, program: Parameters<typeof proForma>[0], lotSqft: number) {
  const landCost = lotSqft * a.landValuePsf;
  const hardCost = program.resGfaSqft * a.hardCostResPsf + program.retailGfaSqft * a.hardCostRetailPsf + program.parkingStalls * a.parkingCostPerStall + program.footprintSqft * a.floodMitigationPsf;
  const totalCost = (landCost + hardCost * (1 + a.softCostPct + a.contingencyPct)) * (1 + a.financingPct);
  const affordableShare = program.units ? program.affordableUnits / program.units : 0;
  const egiRes = program.resGfaSqft * a.efficiency * a.resRentPsf * (1 - affordableShare * a.affordableDiscount) * a.resOccupancy, egiRetail = program.retailGfaSqft * 0.9 * a.retailRentPsf * a.retailOccupancy;
  const noi = egiRes * (1 - a.opexPctRes) + egiRetail * (1 - a.opexPctRetail);
  const cf: number[] = [-(landCost + totalCost * 0.35), -(totalCost * 0.5), -(totalCost * 0.15 - landCost) + noi * 0.4];
  for (let y = 3; y <= a.holdYears; y++) cf.push(noi * (1 + a.rentGrowth) ** (y - 3));
  const egi = egiRes + egiRetail;
  const blendedCap = egi ? (egiRes * a.exitCapRes + egiRetail * a.exitCapRetail) / egi : a.exitCapRes;
  cf[cf.length - 1] += (noi * (1 + a.rentGrowth) ** (a.holdYears - 2) / blendedCap) * 0.98;
  return { irr: irr(cf), yoc: noi / totalCost, noi, totalCost };
}
