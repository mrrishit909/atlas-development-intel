// Domain types for ATLAS. Everything is synthetic (see city.ts); coordinates are WGS84 lon/lat for GeoJSON plus a local
// metre frame (x east, y north from the city origin) that the calculators and the 3D scene use.

export type DistrictCode = "R-2" | "R-5" | "RM-3" | "CM-2" | "CX-4" | "IG";
export type FloodZone = "X" | "AE" | "VE";
export type Use = "residential" | "retail" | "office" | "industrial" | "parking" | "vacant";

export interface Parcel {
  id: string;
  number: string;              // assessor-style parcel number
  address: string;
  district: DistrictCode;
  submarket: string;
  overlays: string[];          // e.g. "TO" transit overlay, "WF" waterfront
  /** polygon ring in lon/lat, closed (first == last) */
  geom: [number, number][];
  /** local metre frame rectangle */
  local: { x: number; y: number; w: number; h: number; corner: boolean; frontage: "N" | "S" | "E" | "W" };
  areaSqft: number;
  currentUse: Use;
  existingHeightFt: number;
  floodZone: FloodZone;
  heat: number;                // 0..1 surface-heat index (synthetic)
  owner: { name: string; titleStatus: "clear" | "lien" | "easement"; lastSaleYear: number; lastSalePrice: number };
}

export interface ZoningRule {
  id: string;
  jurisdiction: string;
  district: DistrictCode;
  section: string;             // citation, e.g. "33.130.210.B"
  topic: "height" | "far" | "coverage" | "setback" | "parking" | "ground_floor" | "height_bonus" | "use" | "open_space" | "design";
  effectiveDate: string;
  sourceUri: string;
  text: string;                // the raw rule text the zoning agent reads
}

export interface Comp {
  id: string;
  submarket: string;
  kind: "rent" | "sale" | "project";
  use: Use;
  value: number;               // rent: $/sf/yr; sale: $/sf of land; project: units
  year: number;
  sizeSqft: number;
  lon: number; lat: number;
  note: string;
}

export interface Hazard { id: string; kind: "flood" | "heat" | "contamination" | "sea_level"; lon: number; lat: number; x: number; y: number; severity: number; detail: string; source: string; year: number }
export interface TransitStop { id: string; name: string; kind: "rail" | "bus"; lon: number; lat: number; x: number; y: number; headwayMin: number }
export interface Amenity { id: string; kind: "grocery" | "park" | "school" | "clinic" | "cafe"; name: string; x: number; y: number }
export interface Road { id: string; name: string; cls: "arterial" | "collector" | "local"; aadt: number; from: [number, number]; to: [number, number] }
export interface Submarket { id: string; name: string; vacancyRes: number; vacancyRetail: number; rentGrowth: number; absorption12moUnits: number; pipelineUnits: number; capRateRes: number; capRateRetail: number }

export interface City {
  version: string;
  seed: number;
  name: string;
  jurisdiction: string;
  origin: { lon: number; lat: number };
  now: string;
  parcels: Parcel[];
  districts: Record<DistrictCode, { name: string; color: string }>;
  zoningRules: ZoningRule[];
  comps: Comp[];
  hazards: Hazard[];
  transit: TransitStop[];
  amenities: Amenity[];
  roads: Road[];
  submarkets: Submarket[];
  demoParcelId: string;
  /** what the generator planted for the demo (tests and the recording read it; the agents never do) */
  planted: { ambiguousRuleId: string; retailTrap: string; floodTrap: string };
}

// ---------- calculator outputs ----------
export interface Envelope {
  lotSqft: number;
  setbacksFt: { front: number; side: number; rear: number };
  footprintSqft: number;       // after setbacks and coverage
  maxCoverage: number;
  maxHeightFt: number;         // base
  bonusHeightFt: number;       // 0 unless the bonus applies
  maxFar: number;
  maxGfaSqft: number;          // min(FAR × lot, footprint × floors)
  maxFloors: number;
  parkingMinPerUnit: number;
  groundFloorActive: boolean;
  citations: string[];
}

export interface MassBox { x: number; y: number; w: number; d: number; z: number; h: number; use: Use }
export interface Program {
  id: string;
  name: string;
  kind: "multifamily" | "mixed_use" | "mixed_use_bonus";
  floors: number;
  heightFt: number;
  footprintSqft: number;
  gfaSqft: number;
  resGfaSqft: number;
  retailGfaSqft: number;
  units: number;
  affordableUnits: number;
  parkingStalls: number;
  massing: MassBox[];
  feasible: boolean;
  violations: string[];
}

export interface Assumptions {
  resRentPsf: number; retailRentPsf: number; resOccupancy: number; retailOccupancy: number;
  hardCostResPsf: number; hardCostRetailPsf: number; parkingCostPerStall: number; softCostPct: number; contingencyPct: number; financingPct: number;
  landValuePsf: number; opexPctRes: number; opexPctRetail: number; rentGrowth: number; exitCapRes: number; exitCapRetail: number; discountRate: number;
  holdYears: number; floodMitigationPsf: number; efficiency: number; affordableDiscount: number;
}

export interface ProForma {
  programId: string;
  assumptions: Assumptions;
  landCost: number; hardCost: number; softCost: number; contingency: number; financing: number; totalCost: number;
  egi: number; opex: number; stabilizedNoi: number;
  yieldOnCost: number; irr: number; npv: number; equityMultiple: number; exitValue: number;
  cashflows: number[];
  sensitivity: { rentPct: number; costPct: number; irr: number; yieldOnCost: number }[];
  capSensitivity: { exitCapRes: number; irr: number }[];
}

export interface Assumption { id: string; programIds: string[]; kind: string; text: string; evidence: string[]; basis: string[]; findingIds: string[] }
export interface Challenge { assumptionId: string; verdict: "supported" | "weak" | "unsupported"; reason: string; missingEvidence: string[]; request: string; adjustment?: Partial<Assumptions> }

export interface Recommendation {
  title: string;
  recommended: string;         // program id
  confidence: number;
  ranking: { programId: string; irr: number; adjustedIrr: number; yieldOnCost: number; adjustedYoc: number; rank: number }[];
  rationale: string[];
  assumptions: Assumption[];
  risks: string[];
  conditions: string[];
}
