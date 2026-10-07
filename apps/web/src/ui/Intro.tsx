"use client";
// The public story, four chapters long, scrolled over the live city: it rises from a flat grid of parcels as you scroll.
// Numbers are counted from the loaded city and the cost baseline that ships with it.
import { useEffect, useRef, useState } from "react";
import { get, runAnalysis, selectParcel, send, useApp } from "../store.ts";
import { introScroll } from "../scene/Scene.tsx";
import { n, usd, pct } from "./fmt.ts";

export default function Intro() {
  const ref = useRef<HTMLDivElement>(null);
  const city = useApp((s) => s.city);
  const ready = useApp((s) => s.load.status === "ready");
  const view = useApp((s) => s.view);
  const [base, setBase] = useState<{ totalCostUsd: number; rawInputTokens: number; committeeInputTokens: number; findings: number; programs: number; unsupported: number; weak: number; assumptions: number; recommended: string } | null>(null);
  useEffect(() => { fetch(`${process.env.NEXT_PUBLIC_BASE_PATH ?? ""}/data/cost-baseline.json`).then((r) => r.json()).then(setBase).catch(() => {}); }, []);
  useEffect(() => {
    const el = ref.current; if (!el) return;
    const onScroll = () => {
      const secs = [...el.querySelectorAll<HTMLElement>("[data-chapter]")];
      const mid = el.scrollTop + el.clientHeight * 0.5;
      let f = 0;
      secs.forEach((s, i) => { const top = s.offsetTop, h = s.offsetHeight; if (mid >= top) f = Math.min(3, i + Math.min(1, (mid - top) / h)); });
      introScroll.f = Math.max(0, f - 0.5);
      const chapter = Math.min(3, Math.round(introScroll.f));
      if (get().view !== `intro${chapter}`) send({ type: "CHAPTER", n: chapter });
    };
    el.addEventListener("scroll", onScroll, { passive: true }); onScroll();
    return () => el.removeEventListener("scroll", onScroll);
  }, []);
  const go = (k: number) => ref.current?.querySelectorAll<HTMLElement>("[data-chapter]")[k]?.scrollIntoView({ behavior: get().reduced ? "auto" : "smooth" });
  const P = city?.parcels ?? [];
  const demo = city ? city.parcels.find((p) => p.id === city.demoParcelId) : null;
  const tokensRatio = base ? Math.round(base.rawInputTokens / base.committeeInputTokens) : 3;
  return (
    <div className="intro" ref={ref} aria-label="Introduction" hidden={!view.startsWith("intro")}>
      <section data-chapter="0" className="chapter">
        <p className="kicker">ATLAS · autonomous development intelligence</p>
        <h1>A site is many disciplines, not one opinion.</h1>
        <p>{ready ? n(P.length) : "1,900"} parcels in a synthetic port city, each at its zoned height. Scroll: the city rises from a flat grid of lots.</p>
        <p className="badge-line"><span className="badge">SYNTHETIC DATA</span> The city, owners, rules, comps and prices are generated. No model is called: agents are deterministic analyzers charged simulated tokens.</p>
        <button className="ghost" onClick={() => go(1)}>Start</button>
      </section>
      <section data-chapter="1" className="chapter">
        <h2>Pick a parcel and the metro dives to the site.</h2>
        <p>{demo ? `${demo.address}: a ${n(demo.areaSqft)} sf surface parking lot on a corner in ${demo.district}, inside a transit overlay and a mapped flood zone.` : "A surface parking lot on a corner in a mixed-use district."} Five agents read their own slices in parallel: parcel facts and mobility on the cheap tier, zoning, market and environment on the mid tier.</p>
      </section>
      <section data-chapter="2" className="chapter">
        <h2>Calculators draw the envelope. Agents do not do arithmetic.</h2>
        <p>The zoning agent turns rule text into cited constraints and says what it cannot resolve; a deterministic calculator extrudes the envelope; the scenario agent proposes programs that must fit inside it; a spreadsheet-parity pro forma gives IRR, NPV and yield on cost. The strongest model sees {base ? n(base.committeeInputTokens) : "5,812"} tokens of findings instead of {base ? n(base.rawInputTokens) : "18,285"}: {tokensRatio}× less.</p>
        <ul className="facts"><li><b>haiku</b> parcel facts and mobility</li><li><b>sonnet</b> zoning, market, environment, scenarios, pro formas</li><li><b>opus</b> the investment committee only</li></ul>
      </section>
      <section data-chapter="3" className="chapter">
        <h2>A recommendation that challenges its own assumptions.</h2>
        <p>On the demo parcel the workflow produces <b>{base?.findings ?? 30}</b> findings and <b>{base?.programs ?? 3}</b> feasible programs for <b>{base ? usd(base.totalCostUsd) : "$0.65"}</b> at list prices. The committee reviews {base?.assumptions ?? 7} assumptions: <b>{base?.unsupported ?? 1}</b> unsupported (retail income in a 14% vacancy submarket), <b>{base?.weak ?? 2}</b> weak (no floodproofing cost, optimistic rent growth), re-runs the pro forma with them adjusted, and re-ranks. Nothing is final until a human approves.</p>
        <div className="cta">
          <button className="primary" onClick={() => { send({ type: "ENTER" }); }}>Open the workspace</button>
          <button className="ghost" onClick={() => { send({ type: "ENTER" }); if (city) { selectParcel(city.demoParcelId); runAnalysis(); } }}>Analyze the demo parcel now</button>
        </div>
      </section>
    </div>
  );
}
void pct;
