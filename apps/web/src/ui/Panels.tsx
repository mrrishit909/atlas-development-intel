"use client";
// The workspace chrome: top bar with the failure lab, workflow stage bar, parcel finder + findings (left), inspector (right:
// parcel, envelope, programs with morphing massing and animated finance, committee verdicts, approval) and the layer bar (bottom).
import { useMemo, useState } from "react";
import { toGeoJSON, type Parcel } from "@atlas/domain";
import { AGENT_ORDER, get, loadCity, metricsFor, provider, runAnalysis, selectFinding, selectParcel, selectProgram, send, set, setFault, setLayer, setSun, setStress, setWhat, useApp } from "../store.ts";
import { isSite } from "../journey.ts";
import Animated from "./Animated.tsx";
import { dollar, hh, m, n, p1, p2, pct, sevIcon, sf, tier, usd, verdictIcon, words } from "./fmt.ts";

const AGENT_OF: Record<string, string> = { parcel_facts: "parcel-agent", site_geometry: "parcel-agent", neighborhood_context: "parcel-agent", max_height: "zoning-agent", max_far: "zoning-agent", lot_coverage: "zoning-agent", setbacks: "zoning-agent", parking_min: "zoning-agent", ground_floor_use: "zoning-agent", height_bonus: "zoning-agent", res_rent: "market-agent", retail_rent: "market-agent", land_value: "market-agent", res_demand: "market-agent", retail_demand: "market-agent", cap_rates: "market-agent", flood_risk: "environment-agent", heat_exposure: "environment-agent", contamination: "environment-agent", resilience: "environment-agent", transit_access: "mobility-agent", amenity_access: "mobility-agent", road_access: "mobility-agent" };
const SHORT = (a: string) => a.replace("-agent", "");
void sevIcon;

export function TopBar() {
  const feed = useApp((s) => s.feed);
  const stage = useApp((s) => s.stage);
  const panel = useApp((s) => s.panel);
  const listView = useApp((s) => s.listView);
  const reduced = useApp((s) => s.reduced);
  const paused = useApp((s) => s.motionPaused);
  const hud = useApp((s) => s.hud);
  const faults = useApp((s) => s.faults);
  const stress = useApp((s) => s.stress);
  const selected = useApp((s) => s.selected);
  const [menu, setMenu] = useState(false);
  const busy = stage !== "idle" && stage !== "done";
  const feedText = { ok: "city data ok", down: "city data down", retrying: `retrying in ${Math.round(feed.waitMs / 1000)} s`, recovered: "city data recovered" }[feed.status];
  return (
    <header className="topbar">
      <span className="brand"><b>ATLAS</b> <small>development intelligence · {provider.kind === "api" ? "API mode" : "static sandbox"}</small></span>
      <span className={`pill feed-${feed.status}`} role="status">{feedText}</span>
      {faults.length ? <span className="pill warn-pill" title={faults.map((f) => `${f.code}${f.model ? ` on ${f.model}` : ""}${f.agent ? ` for ${f.agent}` : ""}`).join(", ")}>fault armed: {faults.map((f) => `${f.code}${f.model ? ` on ${f.model}` : ""}${f.agent ? ` for ${f.agent}` : ""}`).join(", ")}</span> : null}
      <nav aria-label="Views">
        <button className="primary" onClick={() => runAnalysis()} disabled={busy || !selected}>{busy ? "Analyzing…" : stage === "done" ? "Analyze again" : "Analyze parcel"}</button>
        <button aria-pressed={panel === "agents"} onClick={() => set({ panel: panel === "agents" ? null : "agents" })}>Agent map</button>
        <button aria-pressed={panel === "costs"} onClick={() => set({ panel: panel === "costs" ? null : "costs" })}>Costs</button>
        <button aria-pressed={listView} onClick={() => set({ listView: !listView })}>List view</button>
        <button aria-pressed={reduced} onClick={() => set({ reduced: !reduced })}>Reduced motion</button>
        <button aria-pressed={paused} onClick={() => set({ motionPaused: !paused })}>{paused ? "Resume motion" : "Pause motion"}</button>
        <button aria-pressed={hud} onClick={() => set({ hud: !hud })}>Telemetry</button>
        <span className="menu">
          <button aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)}>Failure lab ▾</button>
          {menu ? (
            <div className="menu-pop" role="menu">
              <button role="menuitem" onClick={() => { setMenu(false); provider.feedDown = true; loadCity(); }}>Cut the city data store</button>
              <button role="menuitem" onClick={() => { setMenu(false); provider.feedDown = false; loadCity(); }}>Restore the city data store</button>
              <button role="menuitem" onClick={() => { setMenu(false); setFault("rate-limit-storm"); }}>Arm a 429 storm on haiku and sonnet</button>
              <button role="menuitem" onClick={() => { setMenu(false); setFault("market-outage"); }}>Arm a market-agent provider outage</button>
              <button role="menuitem" onClick={() => { setMenu(false); setFault("opus-timeout"); }}>Arm one opus timeout</button>
              <button role="menuitem" onClick={() => { setMenu(false); setFault(null); }}>Disarm faults</button>
              <button role="menuitem" onClick={() => { setMenu(false); setStress(!stress); }}>{stress ? "Stress test off" : "Stress test: 50,000 extra points"}</button>
            </div>
          ) : null}
        </span>
        <button onClick={() => set({ help: true })} aria-label="Keyboard help">?</button>
      </nav>
    </header>
  );
}

export function Banner() {
  const feed = useApp((s) => s.feed);
  const webgl = useApp((s) => s.webgl);
  const runError = useApp((s) => s.runError);
  if (runError) return <div className="banner warn" role="alert">Analysis failed: {runError}. <button onClick={() => runAnalysis()}>Retry</button></div>;
  if (feed.status === "retrying") return <div className="banner warn" role="alert">City data unavailable ({feed.message}). Retry {feed.attempt} in {Math.round(feed.waitMs / 1000)} s. The last good city stays usable.</div>;
  if (feed.status === "down") return <div className="banner warn" role="alert">City data store is down. Showing the last good city. <button onClick={() => loadCity()}>Retry now</button></div>;
  if (feed.status === "recovered") return <div className="banner ok" role="status">City data recovered. <button onClick={() => set((s) => ({ feed: { ...s.feed, status: "ok" } }))}>Dismiss</button></div>;
  if (webgl === "lost") return <div className="banner warn" role="alert">The GPU context was lost; the list view carries every fact until it is restored.</div>;
  return null;
}

export function StageBar() {
  const stage = useApp((s) => s.stage);
  const log = useApp((s) => s.stageLog);
  const agents = useApp((s) => s.agents);
  const a = useApp((s) => s.analysis);
  const rec = useApp((s) => s.recommendation);
  const inv = useApp((s) => s.invocations);
  const stages = ["select", "collect", "envelope", "programs", "proforma", "committee", "done"] as const;
  const at = stages.indexOf(stage as (typeof stages)[number]);
  if (stage === "idle") return null;
  const last = log.at(-1);
  const running = AGENT_ORDER.filter((x) => ["running", "retrying", "escalated"].includes(agents[x]?.status));
  return (
    <div className="stagebar" role="status" aria-live="polite" aria-label="Workflow progress">
      <ol>{stages.map((s, i) => <li key={s} className={i < at || stage === "done" ? "past" : i === at ? "now" : ""}>{s}</li>)}</ol>
      <p className="small">{stage === "done" && a && rec ? `${a.status === "complete" ? "complete" : "partial"} · ${a.findings.length} findings · ${a.programs.length} programs · ${usd(inv.reduce((x, i) => x + i.estimated_cost_usd, 0))}` : running.length ? running.map((x) => `${x} (${tier[agents[x].model]}${agents[x].status === "retrying" ? ", retry" : agents[x].status === "escalated" ? ", escalated" : ""})`).join(" · ") : last?.message ?? ""}</p>
    </div>
  );
}

const candidates = (parcels: Parcel[]) => parcels.filter((p) => (p.currentUse === "parking" || p.currentUse === "vacant") && (p.district === "CM-2" || p.district === "CX-4" || p.district === "RM-3"));

export function LeftPanel() {
  const city = useApp((s) => s.city);
  const selected = useApp((s) => s.selected);
  const q = useApp((s) => s.query);
  const district = useApp((s) => s.district);
  const findings = useApp((s) => s.findings);
  const sel = useApp((s) => s.selectedFinding);
  const stage = useApp((s) => s.stage);
  const [agent, setAgent] = useState("all");
  const cands = useMemo(() => (city ? candidates(city.parcels) : []), [city]);
  const list = useMemo(() => {
    if (!city) return [];
    const t = q.trim().toLowerCase();
    const base = t || district ? city.parcels : cands;
    return base.filter((p) => (!district || p.district === district) && (!t || `${p.address} ${p.number} ${p.owner.name}`.toLowerCase().includes(t))).sort((a, b) => (a.id === city.demoParcelId ? -1 : b.id === city.demoParcelId ? 1 : b.areaSqft - a.areaSqft)).slice(0, 40);
  }, [city, q, district, cands]);
  const groups = useMemo(() => { const g: Record<string, typeof findings> = {}; for (const f of findings) (g[f.type.startsWith("program_") ? "design-scenario-agent" : f.type === "pro_forma" ? "financial-agent" : AGENT_OF[f.type] ?? "other"] ??= []).push(f); return g; }, [findings]);
  const districts = city ? Object.keys(city.districts) : [];
  return (
    <aside className="panel left" aria-label="Parcels and findings">
      <h2>Parcels <i>{city ? `${n(city.parcels.length)} in ${city.name}` : "loading…"}</i></h2>
      <input type="search" aria-label="Search parcels" placeholder="Search address, parcel number, owner" value={q} onChange={(e) => set({ query: e.target.value })} />
      <div className="chips" role="group" aria-label="Filter by district" style={{ marginTop: 8 }}>
        <button className="chip" aria-pressed={district === null} onClick={() => set({ district: null })}>candidates</button>
        {districts.map((d) => <button key={d} className="chip" aria-pressed={district === d} onClick={() => set({ district: district === d ? null : d })}>{d}</button>)}
      </div>
      <ul className="cj-list" aria-label="Parcel list">
        {list.map((p) => (
          <li key={p.id}><button className={`cj-row ${selected === p.id ? "active" : ""}`} aria-current={selected === p.id} onClick={() => selectParcel(p.id)}>
            <span className="who">{p.address} <i>· {p.district}{p.id === city?.demoParcelId ? " · demo" : ""}</i></span>
            <span className="meta">{sf(p.areaSqft)} · {p.currentUse} · flood {p.floodZone}{p.overlays.length ? ` · ${p.overlays.join("/")}` : ""}</span>
          </button></li>
        ))}
        {!list.length ? <li className="empty">No parcels match.</li> : null}
      </ul>
      {findings.length ? (
        <>
          <h2 style={{ marginTop: 16 }}>Findings <i>{findings.length} from {new Set(findings.flatMap((f) => f.evidence)).size} evidence records</i></h2>
          <div className="chips" role="group" aria-label="Filter by agent">{["all", ...Object.keys(groups)].map((k) => <button key={k} className="chip" aria-pressed={agent === k} onClick={() => setAgent(k)}>{SHORT(k)}</button>)}</div>
          <ul className="cj-list">
            {Object.entries(groups).filter(([k]) => agent === "all" || k === agent).flatMap(([k, fs]) => fs.map((f) => (
              <li key={f.id}><button className={`cj-row ${sel === f.id ? "active" : ""}`} aria-current={sel === f.id} onClick={() => selectFinding(f.id)}>
                <span className="who"><span className={`risk conf-${f.confidence >= 0.8 ? "high" : f.confidence >= 0.6 ? "medium" : "low"}`}>{pct(f.confidence)}</span> {words(f.type)} <i>· {SHORT(k)}</i></span>
                <span className="meta">{f.evidence.length} evidence</span>
              </button></li>
            )))}
          </ul>
        </>
      ) : stage === "idle" && selected ? <p className="empty" style={{ marginTop: 14 }}>Press Analyze parcel: five due-diligence agents work their own slices in parallel, calculators build the envelope and the pro formas, and only compact findings reach the strongest model.</p> : null}
    </aside>
  );
}

function describeEvidence(city: NonNullable<ReturnType<typeof get>["city"]>, id: string) {
  const rule = city.zoningRules.find((r) => r.id === id); if (rule) return `§${rule.section} (${rule.district}): ${rule.text.slice(0, 120)}…`;
  const c = city.comps.find((x) => x.id === id); if (c) return `${c.kind} comp, ${c.use}, ${c.kind === "project" ? `${c.value} units` : `$${c.value}${c.kind === "rent" ? "/sf/yr" : "/sf"}`}, ${c.year}: ${c.note}`;
  const h = city.hazards.find((x) => x.id === id); if (h) return `${h.kind}: ${h.detail} (${h.source})`;
  const t = city.transit.find((x) => x.id === id); if (t) return `${t.kind} stop ${t.name}, every ${t.headwayMin} min`;
  const a = city.amenities.find((x) => x.id === id); if (a) return `${a.kind}: ${a.name}`;
  const r = city.roads.find((x) => x.id === id); if (r) return `${r.name}, ${r.cls}, ${n(r.aadt)} AADT`;
  const p = city.parcels.find((x) => x.id === id); if (p) return `parcel ${p.number}, ${p.address}`;
  return id;
}

function EvidencePacket({ id }: { id: string }) {
  const f = useApp((s) => s.findings.find((x) => x.id === id));
  const city = useApp((s) => s.city);
  const agents = useApp((s) => s.agents);
  if (!f || !city) return null;
  const agent = f.type.startsWith("program_") ? "design-scenario-agent" : f.type === "pro_forma" ? "financial-agent" : AGENT_OF[f.type] ?? "zoning-agent";
  const inv = agents[agent]?.invocation;
  return (
    <section aria-label="Evidence packet">
      <p className="risk big">{words(f.type)}</p>
      <p>{f.summary}</p>
      <dl className="kv">
        <dt>Agent</dt><dd>{agent} on <b>{agents[agent]?.model ?? "sonnet"}</b>{agents[agent]?.escalatedFrom ? ` (escalated from ${agents[agent].escalatedFrom})` : ""}</dd>
        <dt>Confidence</dt><dd>{pct(f.confidence)}</dd>
        {inv ? <><dt>Call</dt><dd>{n(inv.input_tokens)} in / {n(inv.output_tokens)} out tokens · {usd(inv.estimated_cost_usd)} · {inv.latency_ms} ms</dd></> : null}
      </dl>
      <h3>Evidence ({f.evidence.length})</h3>
      <ul className="mini">{f.evidence.slice(0, 12).map((e) => <li key={e} className="small">{describeEvidence(city, e)}</li>)}{f.evidence.length > 12 ? <li className="small muted">+ {f.evidence.length - 12} more</li> : null}</ul>
      {Object.keys(f.data).length ? <details><summary>Structured output</summary><pre className="small">{JSON.stringify(f.data, null, 1)}</pre></details> : null}
    </section>
  );
}

function ParcelCard() {
  const p = useApp((s) => (s.selected ? s.byId.get(s.selected) : null));
  const stage = useApp((s) => s.stage);
  const view = useApp((s) => s.view);
  if (!p) return <p className="empty">Select a parcel in the list or click a block in the city. The camera dives from the metro to the neighbourhood; Analyze parcel takes it to the site.</p>;
  return (
    <section aria-label="Parcel">
      <h2>{p.address}</h2>
      <dl className="kv">
        <dt>Parcel</dt><dd>{p.number}</dd><dt>Zoning</dt><dd>{p.district}{p.overlays.length ? ` · overlay ${p.overlays.join(", ")}` : ""}</dd><dt>Lot</dt><dd>{sf(p.areaSqft)}{p.local.corner ? " · corner" : ""}</dd>
        <dt>Use</dt><dd>{p.currentUse}</dd><dt>Flood</dt><dd>zone {p.floodZone}</dd><dt>Owner</dt><dd>{p.owner.name} · title {p.owner.titleStatus}</dd><dt>Last sale</dt><dd>{p.owner.lastSaleYear} · {dollar(p.owner.lastSalePrice)}</dd>
      </dl>
      <div className="row">
        <button className="primary" onClick={() => runAnalysis()} disabled={stage !== "idle" && stage !== "done"}>Analyze parcel</button>
        {view === "neighborhood" || view === "site" ? <button onClick={() => send({ type: "ZOOM" })}>{view === "site" ? "Back to neighbourhood" : "Zoom to site"}</button> : null}
        <button onClick={() => selectParcel(null)}>Clear</button>
      </div>
    </section>
  );
}

function ProgramsPanel() {
  const programs = useApp((s) => s.programs);
  const active = useApp((s) => s.activeProgram);
  const env = useApp((s) => s.envelope);
  const analysis = useApp((s) => s.analysis);
  const rec = useApp((s) => s.recommendation);
  const what = useApp((s) => s.what);
  const state = useApp((s) => s);
  if (!analysis || !env) return null;
  const pf = state.proformas.find((x) => x.programId === active);
  const mt = active ? metricsFor(state, active) : null;
  const rejected = analysis.rejected;
  return (
    <>
      <h3>Zoning envelope</h3>
      <dl className="kv" aria-label="Envelope">
        <dt>Height</dt><dd>{env.maxHeightFt} ft{env.bonusHeightFt ? ` + ${env.bonusHeightFt} ft bonus` : ""}</dd><dt>FAR</dt><dd>{env.maxFar}:1 → {sf(env.maxGfaSqft)} max GFA</dd>
        <dt>Footprint</dt><dd>{sf(env.footprintSqft)} ({Math.round(env.maxCoverage * 100)}% coverage)</dd><dt>Setbacks</dt><dd>{env.setbacksFt.front} / {env.setbacksFt.side} / {env.setbacksFt.rear} ft</dd>
        <dt>Parking</dt><dd>{env.parkingMinPerUnit} per unit</dd><dt>Sources</dt><dd className="small">{env.citations.join(" ")}</dd>
      </dl>
      <h3>Programs inside the envelope</h3>
      <div className="chips" role="tablist" aria-label="Programs">
        {programs.map((p) => <button key={p.id} role="tab" aria-selected={active === p.id} aria-pressed={active === p.id} className="chip" onClick={() => selectProgram(p.id)}>{p.name}{rec?.recommended === p.id ? " ★" : ""}</button>)}
      </div>
      {rejected.length ? <p className="small muted" aria-label="Rejected programs">Rejected: {rejected.map((r) => `${r.name} (${r.violations[0]})`).join("; ")}</p> : null}
      {active ? (() => { const p = programs.find((x) => x.id === active)!; return (
        <dl className="kv" aria-label="Program">
          <dt>Massing</dt><dd>{p.floors} floors · {p.heightFt} ft</dd><dt>GFA</dt><dd>{sf(p.gfaSqft)}</dd><dt>Units</dt><dd>{p.units}{p.affordableUnits ? ` (${p.affordableUnits} affordable)` : ""}</dd>
          <dt>Retail</dt><dd>{p.retailGfaSqft ? sf(p.retailGfaSqft) : "none"}</dd><dt>Parking</dt><dd>{p.parkingStalls} stalls</dd>
        </dl>); })() : null}
      {pf && mt ? (
        <>
          <h3>Finance <i className="muted">{what[0] || what[1] ? `what-if: rent ${(what[0] * 100).toFixed(0)}%, cost ${(what[1] * 100).toFixed(0)}%` : "as underwritten"}</i></h3>
          <div className="stats" aria-label="Finance">
            <div><b><Animated value={mt.irr} format={p1} /></b><span>IRR{mt.adjustedIrr !== null ? ` · committee ${p1(mt.adjustedIrr)}` : ""}</span></div>
            <div><b><Animated value={mt.yoc} format={p2} /></b><span>yield on cost</span></div>
            <div><b><Animated value={mt.totalCost} format={m} /></b><span>total cost</span></div>
            <div><b><Animated value={mt.noi} format={(x) => `$${(x / 1e6).toFixed(2)}M`} /></b><span>stabilized NOI</span></div>
            <div><b><Animated value={mt.units} format={(x) => String(Math.round(x))} /></b><span>units</span></div>
            <div><b><Animated value={pf.npv} format={m} /></b><span>NPV at {Math.round(pf.assumptions.discountRate * 100)}%</span></div>
          </div>
          <label className="small">Rent <input type="range" aria-label="Rent change" min={-0.2} max={0.2} step={0.01} value={what[0]} onChange={(e) => setWhat(+e.target.value, what[1])} /> {(what[0] * 100).toFixed(0)}%</label>
          <label className="small">Hard cost <input type="range" aria-label="Hard cost change" min={-0.2} max={0.2} step={0.01} value={what[1]} onChange={(e) => setWhat(what[0], +e.target.value)} /> {(what[1] * 100).toFixed(0)}%</label>
          <table className="sens" aria-label="IRR sensitivity (rent down the side, hard cost across)"><caption className="small muted">IRR sensitivity: rent (rows) × hard cost (columns)</caption>
            <thead><tr><th></th>{[-0.1, 0, 0.1].map((c) => <th key={c}>{c > 0 ? "+" : ""}{c * 100}% cost</th>)}</tr></thead>
            <tbody>{[-0.1, 0, 0.1].map((r) => <tr key={r}><th scope="row">{r > 0 ? "+" : ""}{r * 100}% rent</th>{[-0.1, 0, 0.1].map((c) => { const x = pf.sensitivity.find((s) => s.rentPct === r && s.costPct === c)!; return <td key={c} className={x.irr < 0.07 ? "low" : x.irr > 0.1 ? "high" : ""}>{p1(x.irr)}</td>; })}</tr>)}</tbody></table>
        </>
      ) : null}
    </>
  );
}

function CommitteePanel() {
  const rec = useApp((s) => s.recommendation);
  const challenges = useApp((s) => s.challenges);
  const approval = useApp((s) => s.approval);
  const view = useApp((s) => s.view);
  const programs = useApp((s) => s.programs);
  if (!rec) return null;
  const bad = challenges.filter((c) => c.verdict !== "supported");
  const name = (id: string) => programs.find((p) => p.id === id)?.name ?? id;
  return (
    <section aria-label="Investment committee">
      <h2>{rec.title}</h2>
      <p className="small muted">confidence {rec.confidence} · {challenges.length} assumptions reviewed · {bad.length} flagged</p>
      <table className="sens" aria-label="Ranking"><caption className="small muted">Ranking on committee-adjusted IRR</caption><thead><tr><th>#</th><th>Program</th><th>IRR</th><th>Adjusted</th><th>YoC adj.</th></tr></thead>
        <tbody>{rec.ranking.map((r) => <tr key={r.programId}><td>{r.rank}</td><td><button className="link" onClick={() => selectProgram(r.programId)}>{name(r.programId)}</button></td><td>{p1(r.irr)}</td><td>{p1(r.adjustedIrr)}</td><td>{p2(r.adjustedYoc)}</td></tr>)}</tbody></table>
      <h3>Assumptions and the committee's verdict</h3>
      <ol className="claims">{rec.assumptions.map((a) => { const ch = challenges.find((x) => x.assumptionId === a.id); return <li key={a.id} className={ch ? `v-${ch.verdict}` : ""}><span className="verdict" title={ch?.verdict}>{ch ? verdictIcon[ch.verdict] : "·"}</span> {a.text}{ch && ch.verdict !== "supported" ? <span className="challenge"><b>{ch.verdict}:</b> {ch.reason}. <b>Requested:</b> {ch.request}</span> : null}</li>; })}</ol>
      {rec.risks.length ? <><h3>Risks</h3><ul className="rem">{rec.risks.map((r, i) => <li key={i}>{r}</li>)}</ul></> : null}
      <div className="row">
        {approval ? <p className="ok-text" role="status">Approved by {approval.approvedBy} at {approval.at.slice(0, 19).replace("T", " ")} UTC ({approval.mode}). <a download="investment-committee-memo.md" href={`data:text/markdown;charset=utf-8,${encodeURIComponent(approval.memoMarkdown)}`}>Download the committee memo</a></p>
          : <button className="primary" onClick={() => set({ approveOpen: true })} disabled={view === "analyzing"}>Approve and export{bad.length ? ` (${bad.length} flagged)` : ""}</button>}
      </div>
    </section>
  );
}

export function Inspector() {
  const sel = useApp((s) => s.selectedFinding);
  const analysis = useApp((s) => s.analysis);
  const view = useApp((s) => s.view);
  return (
    <aside className="panel right" aria-label="Inspector">
      {sel ? <><button className="ghost small" onClick={() => selectFinding(null)}>← back</button><EvidencePacket id={sel} /></> : (
        <>
          <ParcelCard />
          {analysis ? <ProgramsPanel /> : null}
          {isSite(view) || analysis ? <CommitteePanel /> : null}
        </>
      )}
    </aside>
  );
}

/** Bottom bar: the spatial layers (sun and shadow, traffic, access), the sun hour, the morph between programs, and the GeoJSON export. */
export function LayerBar() {
  const layers = useApp((s) => s.layers);
  const hour = useApp((s) => s.sunHour);
  const programs = useApp((s) => s.programs);
  const active = useApp((s) => s.activeProgram);
  const city = useApp((s) => s.city);
  const selected = useApp((s) => s.selected);
  const geo = useMemo(() => {
    if (!city || !selected) return "";
    const sp = city.parcels.find((p) => p.id === selected)!, c = { x: sp.local.x + sp.local.w / 2, y: sp.local.y + sp.local.h / 2 };
    const near = city.parcels.filter((p) => Math.hypot(p.local.x + p.local.w / 2 - c.x, p.local.y + p.local.h / 2 - c.y) <= 300);
    return `data:application/geo+json;charset=utf-8,${encodeURIComponent(JSON.stringify(toGeoJSON({ parcels: near })))}`;
  }, [city, selected]);
  return (
    <div className="timeline" aria-label="Layers">
      <div className="transport">
        <button aria-pressed={layers.sun} onClick={() => setLayer("sun", !layers.sun)}>Sun and shadow</button>
        <label className="small">Sun <input type="range" aria-label="Sun hour" min={6} max={20} step={0.25} value={hour} onChange={(e) => setSun(+e.target.value)} disabled={!layers.sun} /> {hh(hour)}</label>
        <button aria-pressed={layers.traffic} onClick={() => setLayer("traffic", !layers.traffic)}>Traffic</button>
        <button aria-pressed={layers.access} onClick={() => setLayer("access", !layers.access)}>Pedestrian access</button>
        {programs.length ? <span className="chips" role="group" aria-label="Morph the massing" style={{ margin: 0 }}>{programs.map((p) => <button key={p.id} className="chip" aria-pressed={active === p.id} onClick={() => selectProgram(p.id)}>{p.name}</button>)}</span> : null}
        {city && selected ? <a className="small" download="selected-parcel.geojson" href={geo}>Export site GeoJSON</a> : null}
        <span className="clock small muted">1 unit = 20 m · vertical ×1.5 · shadows approximate · walk rings 2.5, 5, 10 min</span>
      </div>
    </div>
  );
}
