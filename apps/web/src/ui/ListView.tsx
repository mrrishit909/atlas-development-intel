"use client";
// Every fact in the scene as tables: the parcel, envelope, programs, pro formas with sensitivity, findings, the committee's
// verdicts, and the parcels near the site. Also the fallback when WebGL is missing or the GPU context is lost.
import { useMemo } from "react";
import { selectFinding, selectParcel, selectProgram, useApp } from "../store.ts";
import { dollar, m, n, p1, p2, pct, sf, verdictIcon, words } from "./fmt.ts";

export default function ListView() {
  const city = useApp((s) => s.city);
  const selected = useApp((s) => s.selected);
  const findings = useApp((s) => s.findings);
  const env = useApp((s) => s.envelope);
  const programs = useApp((s) => s.programs);
  const proformas = useApp((s) => s.proformas);
  const rec = useApp((s) => s.recommendation);
  const challenges = useApp((s) => s.challenges);
  const webgl = useApp((s) => s.webgl);
  const parcel = selected && city ? city.parcels.find((p) => p.id === selected) : null;
  const near = useMemo(() => (city && parcel ? city.parcels.filter((p) => p.id !== parcel.id && Math.hypot(p.local.x - parcel.local.x, p.local.y - parcel.local.y) <= 150).slice(0, 40) : []), [city, parcel]);
  const cands = useMemo(() => (city ? city.parcels.filter((p) => (p.currentUse === "parking" || p.currentUse === "vacant") && p.district !== "R-2" && p.district !== "IG").slice(0, 40) : []), [city]);
  return (
    <main className="listview" aria-label="List view">
      {webgl !== "ok" ? <div className="banner warn" role="status">{webgl === "lost" ? "The GPU context was lost; every fact is in these tables until it is restored." : "WebGL is not available here; every fact is in these tables."}</div> : null}
      {parcel ? <div className="table-wrap"><table><caption>Selected parcel</caption><tbody>
        <tr><th scope="row">Address</th><td>{parcel.address}</td></tr><tr><th scope="row">Parcel</th><td>{parcel.number}</td></tr><tr><th scope="row">Zoning</th><td>{parcel.district}{parcel.overlays.length ? ` · overlay ${parcel.overlays.join(", ")}` : ""}</td></tr>
        <tr><th scope="row">Lot</th><td>{sf(parcel.areaSqft)}{parcel.local.corner ? " · corner" : ""}</td></tr><tr><th scope="row">Use</th><td>{parcel.currentUse}</td></tr><tr><th scope="row">Flood zone</th><td>{parcel.floodZone}</td></tr><tr><th scope="row">Owner</th><td>{parcel.owner.name} · title {parcel.owner.titleStatus} · sold {parcel.owner.lastSaleYear} for {dollar(parcel.owner.lastSalePrice)}</td></tr></tbody></table></div> : <div className="table-wrap"><table><caption>Candidate parcels (surface lots and vacant land outside R-2 and industrial); select one</caption><thead><tr><th>Address</th><th>District</th><th>Lot</th><th>Use</th><th>Flood</th></tr></thead>
        <tbody>{cands.map((p) => <tr key={p.id}><td><button className="link" onClick={() => selectParcel(p.id)}>{p.address}</button></td><td>{p.district}</td><td className="num">{n(p.areaSqft)}</td><td>{p.currentUse}</td><td>{p.floodZone}</td></tr>)}</tbody></table></div>}
      {env ? <div className="table-wrap"><table><caption>Zoning envelope (deterministic calculator on the zoning agent's cited constraints)</caption><tbody>
        <tr><th scope="row">Height</th><td>{env.maxHeightFt} ft{env.bonusHeightFt ? ` + ${env.bonusHeightFt} ft bonus` : ""} · {env.maxFloors} floors max</td></tr><tr><th scope="row">FAR</th><td>{env.maxFar}:1 · {sf(env.maxGfaSqft)} max GFA</td></tr><tr><th scope="row">Footprint</th><td>{sf(env.footprintSqft)} · {Math.round(env.maxCoverage * 100)}% coverage</td></tr><tr><th scope="row">Setbacks</th><td>{env.setbacksFt.front} / {env.setbacksFt.side} / {env.setbacksFt.rear} ft</td></tr><tr><th scope="row">Parking</th><td>{env.parkingMinPerUnit} per unit</td></tr><tr><th scope="row">Citations</th><td>{env.citations.join(" ")}</td></tr></tbody></table></div> : null}
      {programs.length ? <div className="table-wrap"><table><caption>Programs and pro formas ({programs.length})</caption><thead><tr><th>Program</th><th className="num">Floors</th><th className="num">Height ft</th><th className="num">GFA sf</th><th className="num">Units</th><th className="num">Retail sf</th><th className="num">Stalls</th><th className="num">Total cost</th><th className="num">NOI</th><th className="num">YoC</th><th className="num">IRR</th><th className="num">NPV</th></tr></thead>
        <tbody>{programs.map((p) => { const pf = proformas.find((x) => x.programId === p.id); return <tr key={p.id}><td><button className="link" onClick={() => selectProgram(p.id)}>{p.name}</button></td><td className="num">{p.floors}</td><td className="num">{p.heightFt}</td><td className="num">{n(p.gfaSqft)}</td><td className="num">{p.units}</td><td className="num">{n(p.retailGfaSqft)}</td><td className="num">{p.parkingStalls}</td><td className="num">{pf ? m(pf.totalCost) : "—"}</td><td className="num">{pf ? m(pf.stabilizedNoi) : "—"}</td><td className="num">{pf ? p2(pf.yieldOnCost) : "—"}</td><td className="num">{pf ? p1(pf.irr) : "—"}</td><td className="num">{pf ? m(pf.npv) : "—"}</td></tr>; })}</tbody></table></div> : null}
      {rec ? <div className="table-wrap"><table><caption>Committee ranking on adjusted IRR · recommended {programs.find((p) => p.id === rec.recommended)?.name ?? rec.recommended}</caption><thead><tr><th>#</th><th>Program</th><th className="num">IRR submitted</th><th className="num">IRR adjusted</th><th className="num">YoC adjusted</th></tr></thead>
        <tbody>{rec.ranking.map((r) => <tr key={r.programId}><td>{r.rank}</td><td>{programs.find((p) => p.id === r.programId)?.name ?? r.programId}</td><td className="num">{p1(r.irr)}</td><td className="num">{p1(r.adjustedIrr)}</td><td className="num">{p2(r.adjustedYoc)}</td></tr>)}</tbody></table></div> : null}
      {rec ? <div className="table-wrap"><table><caption>Assumptions and committee verdicts ({challenges.length})</caption><thead><tr><th>Verdict</th><th>Assumption</th><th>Reason / request</th></tr></thead>
        <tbody>{rec.assumptions.map((a) => { const ch = challenges.find((x) => x.assumptionId === a.id); return <tr key={a.id}><td>{ch ? `${verdictIcon[ch.verdict]} ${ch.verdict}` : "—"}</td><td style={{ whiteSpace: "normal" }}>{a.text}</td><td style={{ whiteSpace: "normal" }}>{ch && ch.verdict !== "supported" ? `${ch.reason}. Requested: ${ch.request}` : ""}</td></tr>; })}</tbody></table></div> : null}
      {findings.length ? <div className="table-wrap"><table><caption>Findings ({findings.filter((f) => f.type !== "pro_forma").length})</caption><thead><tr><th>Confidence</th><th>Type</th><th>Summary</th><th className="num">Evidence</th></tr></thead>
        <tbody>{findings.filter((f) => f.type !== "pro_forma").map((f) => <tr key={f.id}><td className="num">{pct(f.confidence)}</td><td><button className="link" onClick={() => selectFinding(f.id)}>{words(f.type)}</button></td><td style={{ whiteSpace: "normal" }}>{f.summary}</td><td className="num">{f.evidence.length}</td></tr>)}</tbody></table></div> : null}
      {parcel ? <div className="table-wrap"><table><caption>Parcels within 150 m ({near.length})</caption><thead><tr><th>Address</th><th>District</th><th>Use</th><th className="num">Height ft</th><th className="num">Lot sf</th></tr></thead>
        <tbody>{near.map((p) => <tr key={p.id}><td><button className="link" onClick={() => selectParcel(p.id)}>{p.address}</button></td><td>{p.district}</td><td>{p.currentUse}</td><td className="num">{p.existingHeightFt}</td><td className="num">{n(p.areaSqft)}</td></tr>)}</tbody></table></div> : null}
    </main>
  );
}
