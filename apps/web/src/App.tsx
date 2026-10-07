"use client";
import dynamic from "next/dynamic";
import { useEffect, useRef } from "react";
import { prefersReducedMotion } from "@atlas/motion";
import { get, loadCity, runAnalysis, selectFinding, selectParcel, selectProgram, send, set, setLayer, setSun, setWhat, useApp } from "./store.ts";
import { readLink, writeLink } from "./url.ts";
import { isIntro } from "./journey.ts";
import { orchestrator, telemetry } from "./runtime.ts";
import Intro from "./ui/Intro.tsx";
import { Banner, Inspector, LayerBar, LeftPanel, StageBar, TopBar } from "./ui/Panels.tsx";
import { ApproveDialog, Help, Palette } from "./ui/Dialogs.tsx";
import ListView from "./ui/ListView.tsx";
import AgentMap from "./ui/AgentMap.tsx";
import Costs from "./ui/Costs.tsx";
import Hud from "./ui/Hud.tsx";

const Scene = dynamic(() => import("./scene/Scene.tsx"), { ssr: false });

function hasWebGL() { try { return !!document.createElement("canvas").getContext("webgl2"); } catch { return false; } }

function useKeyboard() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA" || (e.target as HTMLElement)?.closest?.("dialog")) return;
      const s = get();
      if ((e.key === "k" && (e.metaKey || e.ctrlKey)) || e.key === "/") { e.preventDefault(); set({ palette: true }); return; }
      if (isIntro(s.view) || e.altKey || e.metaKey || e.ctrlKey) return;
      const at = s.findings.findIndex((f) => f.id === s.selectedFinding);
      switch (e.key) {
        case "[": if (s.findings.length) selectFinding(s.findings[(at - 1 + s.findings.length) % s.findings.length].id); break;
        case "]": if (s.findings.length) selectFinding(s.findings[(at + 1) % s.findings.length].id); break;
        case "i": case "I": runAnalysis(); break;
        case "1": case "2": case "3": { const p = s.programs[Number(e.key) - 1]; if (p) selectProgram(p.id); break; }
        case "s": case "S": setLayer("sun", !s.layers.sun); break;
        case "t": case "T": setLayer("traffic", !s.layers.traffic); break;
        case "v": case "V": setLayer("access", !s.layers.access); break;
        case "z": case "Z": if (s.selected && (s.view === "neighborhood" || s.view === "site")) send({ type: "ZOOM" }); break;
        case "a": case "A": set({ panel: s.panel === "agents" ? null : "agents" }); break;
        case "c": case "C": set({ panel: s.panel === "costs" ? null : "costs" }); break;
        case "l": case "L": set({ listView: !s.listView }); break;
        case "m": case "M": set({ reduced: !s.reduced }); break;
        case "p": case "P": set({ motionPaused: !s.motionPaused }); break;
        case "?": set({ help: true }); break;
        case "Escape": if (s.panel) set({ panel: null }); else if (s.selectedFinding) selectFinding(null); else if (s.selected) selectParcel(null); break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

/** Restore state from the URL once data is loaded, then keep the URL in step with the state. */
function useDeepLink() {
  const ready = useApp((s) => s.load.status === "ready");
  const applied = useRef(false);
  useEffect(() => {
    if (!ready || applied.current) return;
    applied.current = true;
    const l = readLink(location.search);
    if (l.rm) set({ reduced: true });
    if (l.view) set({ listView: true });
    if (l.panel) set({ panel: l.panel });
    if (l.lyr) set((s) => ({ layers: { ...s.layers, ...Object.fromEntries(l.lyr!.map((k) => [k, true])) } }));
    if (l.sun !== undefined) setSun(l.sun);
    if (l.enter || l.run || l.stage || l.p) send({ type: "ENTER" });
    if (l.p) selectParcel(l.p);
    const after = () => { if (l.prog) selectProgram(l.prog); if (l.what) setWhat(l.what[0], l.what[1]); if (l.f) selectFinding(l.f); if (l.stage === "approved") set({ approveOpen: true }); };
    if (l.run || l.stage) { if (!get().selected && get().city) selectParcel(get().city!.demoParcelId); runAnalysis().then(after); }
    else if (l.prog || l.what) after();
    let last = "";
    setInterval(() => {
      const s = get();
      if (isIntro(s.view)) return;
      const ran = s.stage === "done" || s.view === "review" || s.view === "approved";
      const lyr = (Object.keys(s.layers) as (keyof typeof s.layers)[]).filter((k) => s.layers[k]);
      const link = writeLink({ enter: true, run: ran, stage: s.view === "approved" ? "approved" : s.view === "review" ? "review" : undefined, p: s.selected ?? undefined, prog: ran ? s.activeProgram ?? undefined : undefined, f: s.selectedFinding ?? undefined, lyr, sun: s.layers.sun ? s.sunHour : undefined, what: ran ? s.what : undefined, panel: s.panel ?? undefined, view: s.listView ? "list" : undefined, rm: s.reduced || undefined }) || "?enter=1";
      if (link !== last) { last = link; history.replaceState(null, "", link); }
    }, 400);
  }, [ready]);
}

export default function App() {
  const view = useApp((s) => s.view);
  const listView = useApp((s) => s.listView);
  const panel = useApp((s) => s.panel);
  const webgl = useApp((s) => s.webgl);
  const load = useApp((s) => s.load);
  const announce = useApp((s) => s.announce);
  const reduced = useApp((s) => s.reduced);
  const loaded = useApp((s) => s.city !== null);
  useKeyboard();
  useDeepLink();
  useEffect(() => {
    const mq = matchMedia("(prefers-reduced-motion: reduce)");
    set({ reduced: prefersReducedMotion() || readLink(location.search).rm === true, webgl: hasWebGL() ? "ok" : "unsupported" });
    const onChange = () => set({ reduced: mq.matches });
    mq.addEventListener("change", onChange);
    telemetry.start();
    loadCity();
    (window as unknown as { __atlas: unknown; __atlasMotion: unknown }).__atlas = { state: get, telemetry: () => telemetry.s }; // read-only handles for e2e + recorder
    (window as unknown as { __atlasMotion: unknown }).__atlasMotion = () => Object.fromEntries(["env", "cam", "rise", "lyr:sun", "lyr:traffic", "lyr:access", ...Array.from({ length: 10 }, (_, i) => `prog:${i}`)].map((k) => [k, orchestrator.get(k) ?? []]));
    return () => mq.removeEventListener("change", onChange);
  }, []);
  useEffect(() => { document.documentElement.dataset.reduced = reduced ? "1" : "0"; }, [reduced]);
  const intro = isIntro(view);
  const show3d = !listView && webgl === "ok";
  return (
    <div className={`app view-${view} ${intro ? "is-intro" : "is-sandbox"}`}>
      <a className="skip" href="#main-panels">Skip to the panels</a>
      {webgl !== "unsupported" ? <div className="globe-wrap" aria-hidden={!show3d} style={{ visibility: show3d || intro ? "visible" : "hidden" }}><Scene /></div> : null}
      <div className="sr-only" role="status" aria-live="polite">{announce}</div>
      {load.status === "error" ? <div className="banner warn" role="alert">Could not load the city: {load.message}. <button onClick={() => loadCity()}>Retry</button></div> : null}
      {load.status === "loading" && !intro && !loaded ? <div className="loading" role="status">Loading city…</div> : null}
      <Intro />
      {!intro ? (
        <>
          <TopBar />
          <Banner />
          <StageBar />
          <div id="main-panels" className="panels">
            {listView || webgl !== "ok" ? <ListView /> : panel === "agents" ? <AgentMap /> : panel === "costs" ? <Costs /> : null}
            <LeftPanel />
            <Inspector />
          </div>
          <LayerBar />
          <Hud />
        </>
      ) : null}
      <ApproveDialog />
      <Palette />
      <Help />
    </div>
  );
}
