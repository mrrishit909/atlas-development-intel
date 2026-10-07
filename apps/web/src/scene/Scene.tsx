"use client";
// The city: every parcel as a block at its zoned district colour, rising from a flat grid as the story scrolls. Selecting a
// parcel flies the camera metro -> neighborhood -> site; the zoning envelope extrudes over the parcel, the programs are
// massings that morph into each other, and the sun/shadow, traffic and access layers fade in as spatial layers over the same
// geometry. Every position is a deterministic function of the city and the store; the camera follows the view in the store
// through the orchestrator (reduced motion = instant). Scene units: 1 unit = 20 m on the ground, vertical exaggeration 1.5.
import { Canvas, useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { get, selectParcel, set, useApp, AGENT_ORDER } from "../store.ts";
import { orchestrator, telemetry } from "../runtime.ts";
import { isIntro, isSite } from "../journey.ts";
import { SQFT_PER_M2, type City, type Parcel } from "@atlas/domain";

export const introScroll = { f: 0 };
export const S = 1 / 20, VX = 1.5, CX = 1200, CY = 900, FT = 0.3048;
export const sx = (x: number) => (x - CX) * S;
export const sz = (y: number) => -(y - CY) * S;
export const centerOf = (p: Parcel) => ({ x: p.local.x + p.local.w / 2, y: p.local.y + p.local.h / 2 });
const SLOTS = 10;
const USE_COLOR: Record<string, string> = { residential: "#6fa8dc", retail: "#f0b04f", office: "#9aa6b8", parking: "#555d6b", industrial: "#7d7f8a", vacant: "#444" };
const WORKSPACES: Record<string, [number, number, number]> = { "parcel-agent": [-62, 14, -40], "mobility-agent": [-62, 14, -20], "zoning-agent": [-62, 14, 0], "market-agent": [62, 14, -40], "environment-agent": [62, 14, -20], "design-scenario-agent": [62, 14, 0], "financial-agent": [62, 14, 20], "investment-committee-agent": [0, 24, -60] };
function hash(s: string) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0) / 4294967296; }
const clamp = (x: number, a = 0, b = 1) => Math.max(a, Math.min(b, x));

export function sunVector(hour: number) {
  const elev = Math.max(0.12, (62 * Math.PI / 180) * Math.sin((Math.PI * (hour - 6)) / 14));
  const theta = (12 - hour) * 15 * Math.PI / 180; // morning = east
  return { elev, dir: new THREE.Vector3(Math.sin(theta), 0, Math.cos(theta)).normalize() }; // horizontal direction toward the sun (east = +x, south = +z)
}

function disc() {
  const c = document.createElement("canvas"); c.width = c.height = 64;
  const g = c.getContext("2d")!; const grd = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grd.addColorStop(0, "rgba(255,255,255,1)"); grd.addColorStop(0.4, "rgba(255,255,255,0.9)"); grd.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = grd; g.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
}

function Lights() {
  const dir = useRef<THREE.DirectionalLight>(null!);
  useFrame(() => {
    const s = get(), sun = sunVector(s.layers.sun ? s.sunHour : 15);
    dir.current.position.set(sun.dir.x * 60, Math.sin(sun.elev) * 80 + 6, sun.dir.z * 60);
    dir.current.intensity = 1.1 + (s.layers.sun ? 0.6 * Math.sin(sun.elev) : 0);
  });
  return <><ambientLight intensity={0.9} /><directionalLight ref={dir} intensity={1.2} color="#fff3e0" /></>;
}

function CityBlocks({ city }: { city: City }) {
  const mesh = useRef<THREE.InstancedMesh>(null!);
  const plate = useRef<THREE.Mesh>(null!);
  const P = city.parcels;
  const geo = useMemo(() => { const g = new THREE.BoxGeometry(1, 1, 1); return g; }, []);
  const info = useMemo(() => P.map((p) => { const c = centerOf(p); return { x: sx(c.x), z: sz(c.y), w: p.local.w * S * 0.82, d: p.local.h * S * 0.82, h: Math.max(p.currentUse === "vacant" || p.currentUse === "parking" ? 0.5 : p.existingHeightFt * FT, 0.5) * S * VX, dn: Math.hypot(sx(c.x), sz(c.y)) / 75 }; }), [P]);
  const dummy = useMemo(() => new THREE.Object3D(), []);
  const last = useRef({ rise: -1, sel: "" , n: 0 });
  useEffect(() => { const col = new THREE.Color(); P.forEach((p, i) => { col.set(city.districts[p.district].color); mesh.current.setColorAt(i, col); }); mesh.current.instanceColor!.needsUpdate = true; last.current.rise = -1; }, [P, city]);
  useFrame(() => {
    const s = get();
    const rv = orchestrator.get("rise")?.[0] ?? 0;
    const sel = s.selected ?? "";
    if (Math.abs(rv - last.current.rise) < 1e-4 && sel === last.current.sel) return;
    last.current.rise = rv; last.current.sel = sel;
    for (let i = 0; i < P.length; i++) {
      const f = info[i], r = clamp((rv * 1.35 - f.dn) / 0.35), h = Math.max(0.03, f.h * r);
      const hide = P[i].id === sel;
      dummy.position.set(f.x, h / 2, f.z); dummy.scale.set(hide ? 0.0001 : f.w, hide ? 0.0001 : h, hide ? 0.0001 : f.d); dummy.updateMatrix();
      mesh.current.setMatrixAt(i, dummy.matrix);
    }
    mesh.current.instanceMatrix.needsUpdate = true;
    if (plate.current) { const p = s.selected ? s.byId.get(s.selected) : null; plate.current.visible = !!p; if (p) { const c = centerOf(p); plate.current.position.set(sx(c.x), 0.03, sz(c.y)); plate.current.scale.set(p.local.w * S, 1, p.local.h * S); } }
  });
  const onClick = (e: ThreeEvent<MouseEvent>) => { e.stopPropagation(); const s = get(); if (isIntro(s.view) || e.instanceId === undefined) return; const p = P[e.instanceId]; if (p) selectParcel(p.id); };
  return (
    <>
      <instancedMesh ref={mesh} args={[geo, undefined, P.length]} frustumCulled={false} onClick={onClick}><meshStandardMaterial roughness={0.85} metalness={0.05} /></instancedMesh>
      <mesh ref={plate} rotation={[-Math.PI / 2, 0, 0]} visible={false}><planeGeometry args={[1, 1]} /><meshBasicMaterial color="#5ef2c2" transparent opacity={0.55} /></mesh>
    </>
  );
}

function Roads({ city }: { city: City }) {
  const geo = useMemo(() => { const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(city.roads.flatMap((r) => [sx(r.from[0]), 0.01, sz(r.from[1]), sx(r.to[0]), 0.01, sz(r.to[1])]), 3)); return g; }, [city]);
  return <lineSegments geometry={geo} frustumCulled={false}><lineBasicMaterial color="#1b2a40" transparent opacity={0.8} /></lineSegments>;
}

/** The site: envelope extrusion, the morphing program massing, and the three spatial layers. */
function Site({ city, sprite }: { city: City; sprite: THREE.Texture }) {
  const selected = useApp((s) => s.selected);
  const parcel = selected ? city.parcels.find((p) => p.id === selected) ?? null : null;
  const envBase = useRef<THREE.Mesh>(null!), envBonus = useRef<THREE.Mesh>(null!), envLines = useRef<THREE.LineSegments>(null!);
  const mass = useRef<THREE.InstancedMesh>(null!);
  const shadow = useRef<THREE.InstancedMesh>(null!), shadowMat = useRef<THREE.MeshBasicMaterial>(null!);
  const traffic = useRef<THREE.Points>(null!), trafficMat = useRef<THREE.PointsMaterial>(null!);
  const rings = useRef<THREE.Group>(null!), access = useRef<THREE.Points>(null!), accessMat = useRef<THREE.PointsMaterial>(null!), railLine = useRef<THREE.LineSegments>(null!);
  const dummy = useMemo(() => new THREE.Object3D(), []);
  const ctr = parcel ? centerOf(parcel) : { x: 0, y: 0 };
  // neighbours that cast shadows (within 250 m, built)
  const neigh = useMemo(() => (parcel ? city.parcels.filter((q) => q.id !== parcel.id && q.existingHeightFt > 0 && Math.hypot(centerOf(q).x - ctr.x, centerOf(q).y - ctr.y) < 250).slice(0, 220).map((q) => { const c = centerOf(q); return { x: sx(c.x), z: sz(c.y), hx: (q.local.w * S * 0.82) / 2, hz: (q.local.h * S * 0.82) / 2, h: q.existingHeightFt * FT * S * VX }; }) : []), [city, parcel, ctr.x, ctr.y]);
  const N_TRAFFIC = 420;
  const roadsNear = useMemo(() => {
    if (!parcel) return [];
    return city.roads.map((r) => {
      const horiz = r.from[1] === r.to[1], fixed = horiz ? r.from[1] : r.from[0], along = horiz ? ctr.x : ctr.y;
      const perp = horiz ? ctr.y : ctr.x;
      if (Math.abs(fixed - perp) > 450) return null;
      const a = Math.max(0, along - 450), b = Math.min(horiz ? 2400 : 1800, along + 450);
      return { r, horiz, fixed, a, b };
    }).filter((x): x is NonNullable<typeof x> => !!x);
  }, [city, parcel, ctr.x, ctr.y]);
  const trafficGeo = useMemo(() => { const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(new Float32Array(N_TRAFFIC * 3).fill(999), 3)); g.setAttribute("color", new THREE.Float32BufferAttribute(new Float32Array(N_TRAFFIC * 3), 3)); return g; }, []);
  const accessPts = useMemo(() => {
    if (!parcel) return { pos: new Float32Array(0), col: new Float32Array(0), n: 0, rail: null as null | [number, number] };
    const pts: [number, number, string][] = [];
    for (const t of city.transit) if (Math.hypot(t.x - ctr.x, t.y - ctr.y) < 1200) pts.push([t.x, t.y, t.kind === "rail" ? "#ff7a59" : "#8fa3bf"]);
    for (const a of city.amenities) if (Math.hypot(a.x - ctr.x, a.y - ctr.y) < 900) pts.push([a.x, a.y, { grocery: "#5ef2c2", park: "#7fd66b", school: "#c792ff", clinic: "#ff6b9a", cafe: "#ffb454" }[a.kind]!]);
    const rail = city.transit.filter((t) => t.kind === "rail").sort((a, b) => Math.hypot(a.x - ctr.x, a.y - ctr.y) - Math.hypot(b.x - ctr.x, b.y - ctr.y))[0];
    const col = new THREE.Color();
    return { pos: new Float32Array(pts.flatMap(([x, y]) => [sx(x), 0.25, sz(y)])), col: new Float32Array(pts.flatMap(([, , c]) => { col.set(c); return [col.r, col.g, col.b]; })), n: pts.length, rail: rail ? ([rail.x, rail.y] as [number, number]) : null };
  }, [city, parcel, ctr.x, ctr.y]);
  const accessGeo = useMemo(() => { const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(accessPts.pos, 3)); g.setAttribute("color", new THREE.Float32BufferAttribute(accessPts.col, 3)); return g; }, [accessPts]);
  const railGeo = useMemo(() => { const g = new THREE.BufferGeometry(); const r = accessPts.rail; g.setAttribute("position", new THREE.Float32BufferAttribute(r && parcel ? [sx(ctr.x), 0.3, sz(ctr.y), sx(r[0]), 0.3, sz(r[1])] : [0, 0, 0, 0, 0, 0], 3)); return g; }, [accessPts, parcel, ctr.x, ctr.y]);
  const lineGeo = useMemo(() => new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)), []);

  useFrame((st) => {
    const s = get();
    if (!parcel) return;
    const cx = sx(ctr.x), cz = sz(ctr.y);
    // envelope: tween [base m, bonus m] toward the analysis envelope (0 until it exists), footprint from the envelope
    const env = s.envelope;
    const targetEnv = env ? [env.maxHeightFt * FT, env.bonusHeightFt * FT] : [0, 0];
    const curEnv = orchestrator.get("env") ?? [0, 0];
    if (!orchestrator.get("env")) orchestrator.set("env", [0, 0]);
    else if (!orchestrator.busy("env") && curEnv.some((v, i) => Math.abs(v - targetEnv[i]) > 1e-3)) orchestrator.to("env", targetEnv, 1400);
    const e = orchestrator.get("env")!;
    const fw = env ? Math.sqrt((env.footprintSqft / SQFT_PER_M2) * (parcel.local.w / parcel.local.h)) : parcel.local.w, fh = env ? env.footprintSqft / SQFT_PER_M2 / fw : parcel.local.h;
    const ox = parcel.local.x + parcel.local.w / 2, oy = parcel.local.y + (parcel.local.frontage === "S" ? fh / 2 : parcel.local.h - fh / 2);
    const place = (m: THREE.Object3D, base: number, h: number) => { m.visible = h > 0.01; m.position.set(sx(ox), (base + h / 2) * S * VX, sz(oy)); m.scale.set(fw * S, Math.max(0.0001, h * S * VX), fh * S); };
    place(envBase.current, 0, e[0]); place(envBonus.current, e[0], e[1]); place(envLines.current, 0, e[0] + e[1]);
    // programs: slot i tweens toward the active program's box i (or collapses)
    const prog = s.programs.find((p) => p.id === s.activeProgram);
    const col = new THREE.Color();
    for (let i = 0; i < SLOTS; i++) {
      const b = prog?.massing[i];
      const key = `prog:${i}`;
      const tgt = b ? [sx(b.x + b.w / 2), sz(b.y + b.d / 2), b.w * S, b.d * S, b.z * S * VX, b.h * S * VX] : [...(orchestrator.get(key)?.slice(0, 4) ?? [sx(ox), sz(oy), 0, 0]), (orchestrator.get(key)?.[4] ?? 0) + (orchestrator.get(key)?.[5] ?? 0), 0];
      const cur = orchestrator.get(key);
      if (!cur) orchestrator.set(key, [tgt[0], tgt[1], tgt[2], tgt[3], tgt[4], 0]);
      else if (cur.some((v, k) => Math.abs(v - tgt[k]) > 1e-3) && !orchestrator.busy(key)) orchestrator.to(key, tgt, 1100, "inOutCubic");
      const v = orchestrator.get(key)!;
      dummy.position.set(v[0], v[4] + v[5] / 2, v[1]); dummy.scale.set(Math.max(0.0001, v[2]), Math.max(0.0001, v[5]), Math.max(0.0001, v[3])); dummy.updateMatrix();
      mass.current.setMatrixAt(i, dummy.matrix);
      col.set(USE_COLOR[b?.use ?? "residential"]); mass.current.setColorAt(i, col);
    }
    mass.current.instanceMatrix.needsUpdate = true; mass.current.instanceColor!.needsUpdate = true;
    // layers fade in and out
    for (const k of ["sun", "traffic", "access"] as const) { const key = `lyr:${k}`, t = s.layers[k] ? 1 : 0; if (!orchestrator.get(key)) orchestrator.set(key, [0]); else if (!orchestrator.busy(key) && Math.abs(orchestrator.get(key)![0] - t) > 1e-3) orchestrator.to(key, [t], 900); }
    const lsun = orchestrator.get("lyr:sun")![0], ltraf = orchestrator.get("lyr:traffic")![0], lacc = orchestrator.get("lyr:access")![0];
    // shadows from the neighbours and the current massing (approximate: bounding rectangle of the footprint swept along the shadow)
    shadow.current.visible = lsun > 0.01; shadowMat.current.opacity = 0.5 * lsun;
    if (lsun > 0.01) {
      const sun = sunVector(s.sunHour), len = (h: number) => Math.min(30, h / Math.tan(sun.elev));
      let n = 0;
      const quad = (x: number, z: number, hx: number, hz: number, h: number) => { const L = len(h), ox2 = -sun.dir.x * L, oz2 = -sun.dir.z * L; dummy.position.set(x + ox2 / 2, 0.02, z + oz2 / 2); dummy.scale.set(hx * 2 + Math.abs(ox2), 1, hz * 2 + Math.abs(oz2)); dummy.updateMatrix(); shadow.current.setMatrixAt(n++, dummy.matrix); };
      for (const q of neigh) quad(q.x, q.z, q.hx, q.hz, q.h);
      for (let i = 0; i < SLOTS; i++) { const v = orchestrator.get(`prog:${i}`)!; if (v[5] > 0.02) quad(v[0], v[1], v[2] / 2, v[3] / 2, v[4] + v[5]); }
      shadow.current.count = n; shadow.current.instanceMatrix.needsUpdate = true;
    }
    // traffic: particles on the nearby roads, speed and colour by AADT; still under reduced motion
    trafficMat.current.opacity = 0.95 * ltraf; traffic.current.visible = ltraf > 0.01;
    if (ltraf > 0.01 && roadsNear.length) {
      const pos = trafficGeo.attributes.position as THREE.BufferAttribute, colA = trafficGeo.attributes.color as THREE.BufferAttribute;
      const tot = roadsNear.reduce((a, r) => a + Math.sqrt(r.r.aadt), 0);
      const c = new THREE.Color();
      for (let i = 0; i < N_TRAFFIC; i++) {
        let pick = hash(`tr${i}`) * tot, ri = 0; while (ri < roadsNear.length - 1 && (pick -= Math.sqrt(roadsNear[ri].r.aadt)) > 0) ri++;
        const R = roadsNear[ri], speed = (0.02 + R.r.aadt / 400000) * (i % 2 ? 1 : -1);
        const u = (((hash(`u${i}`) + (s.reduced ? 0 : st.clock.elapsedTime * speed)) % 1) + 1) % 1, along = R.a + (R.b - R.a) * u, lane = (i % 2 ? 1 : -1) * 2.2;
        const mx = R.horiz ? along : R.fixed + lane, my = R.horiz ? R.fixed + lane : along;
        pos.setXYZ(i, sx(mx), 0.12, sz(my));
        c.set(R.r.aadt > 10000 ? "#ff6b5a" : R.r.aadt > 3000 ? "#ffb454" : "#7fb2ff"); colA.setXYZ(i, c.r, c.g, c.b);
      }
      pos.needsUpdate = true; colA.needsUpdate = true;
    }
    // access: walk rings (400 m, 800 m), transit and amenity points, the line to the nearest rail station
    rings.current.visible = lacc > 0.01; rings.current.scale.setScalar(Math.max(0.0001, lacc)); rings.current.position.set(cx, 0.05, cz);
    accessMat.current.opacity = lacc; access.current.visible = lacc > 0.01; railLine.current.visible = lacc > 0.01;
  });
  if (!parcel) return null;
  return (
    <group>
      <mesh ref={envBase}><boxGeometry args={[1, 1, 1]} /><meshBasicMaterial color="#5ef2c2" transparent opacity={0.1} depthWrite={false} /></mesh>
      <mesh ref={envBonus}><boxGeometry args={[1, 1, 1]} /><meshBasicMaterial color="#ffb454" transparent opacity={0.13} depthWrite={false} /></mesh>
      <lineSegments ref={envLines} geometry={lineGeo}><lineBasicMaterial color="#5ef2c2" /></lineSegments>
      <instancedMesh ref={mass} args={[undefined, undefined, SLOTS]} frustumCulled={false}><boxGeometry args={[1, 1, 1]} /><meshStandardMaterial roughness={0.6} metalness={0.1} /></instancedMesh>
      <instancedMesh ref={shadow} args={[undefined, undefined, 260]} frustumCulled={false} visible={false}><planeGeometry args={[1, 1]} /><meshBasicMaterial ref={shadowMat} color="#000" transparent opacity={0} depthWrite={false} side={THREE.DoubleSide} /></instancedMesh>
      <points ref={traffic} geometry={trafficGeo} frustumCulled={false} visible={false}><pointsMaterial ref={trafficMat} size={0.55} vertexColors map={sprite} transparent opacity={0} depthWrite={false} /></points>
      <group ref={rings} visible={false}>{[200, 400, 800].map((m) => <mesh key={m} rotation={[-Math.PI / 2, 0, 0]}><ringGeometry args={[m * S - 0.05, m * S, 96]} /><meshBasicMaterial color="#5ef2c2" transparent opacity={0.7} side={THREE.DoubleSide} depthWrite={false} depthTest={false} /></mesh>)}</group>
      <points ref={access} geometry={accessGeo} frustumCulled={false} visible={false}><pointsMaterial ref={accessMat} size={0.6} vertexColors map={sprite} transparent opacity={0} depthWrite={false} /></points>
      <lineSegments ref={railLine} geometry={railGeo} visible={false}><lineBasicMaterial color="#ff7a59" transparent opacity={0.8} /></lineSegments>
    </group>
  );
}

/** Evidence packets: parcel -> agent workspace while due diligence runs; stress mode adds 50,000 points. */
function Packets({ sprite }: { sprite: THREE.Texture }) {
  const stress = useApp((s) => s.stress);
  const ref = useRef<THREE.Points>(null!);
  const N = 200;
  const geo = useMemo(() => { const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(new Float32Array(N * 3).fill(999), 3)); return g; }, []);
  const stressGeo = useMemo(() => { if (!stress) return null; const n = 50000, a = new Float32Array(n * 3); for (let i = 0; i < n; i++) { a[i * 3] = (hash(`s${i}`) - 0.5) * 150; a[i * 3 + 1] = hash(`y${i}`) * 4; a[i * 3 + 2] = (hash(`t${i}`) - 0.5) * 112; } const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(a, 3)); return g; }, [stress]);
  useFrame((st) => {
    const s = get(), pk = geo.attributes.position as THREE.BufferAttribute;
    const p = s.selected ? s.byId.get(s.selected) : null;
    let n = 0;
    if (p) {
      const c = centerOf(p), A = [sx(c.x), 1, sz(c.y)];
      for (const ag of AGENT_ORDER) {
        if (!["running", "retrying", "escalated"].includes(s.agents[ag]?.status)) continue;
        const W = WORKSPACES[ag];
        for (let i = 0; i < 24 && n < N; i++, n++) { const u = s.reduced ? 0.5 : (st.clock.elapsedTime * 0.5 + hash(`${ag}${i}`)) % 1; const arc = Math.sin(u * Math.PI) * 10; pk.setXYZ(n, A[0] + (W[0] - A[0]) * u + (hash(`j${i}`) - 0.5) * 0.6, A[1] + (W[1] - A[1]) * u + arc, A[2] + (W[2] - A[2]) * u); }
      }
    }
    for (; n < N; n++) pk.setXYZ(n, 999, 999, 999);
    pk.needsUpdate = true;
  });
  return (
    <>
      <points ref={ref} geometry={geo} frustumCulled={false}><pointsMaterial size={0.7} color="#7fb2ff" map={sprite} transparent depthWrite={false} /></points>
      {stressGeo ? <points geometry={stressGeo} frustumCulled={false}><pointsMaterial size={0.18} color="#2a3a52" transparent depthWrite={false} /></points> : null}
    </>
  );
}

function Rig({ city }: { city: City }) {
  const { gl, camera } = useThree();
  const stress = useApp((s) => s.stress);
  const lastSample = useRef(0);
  useEffect(() => {
    const c = gl.domElement;
    const lost = (e: Event) => { e.preventDefault(); telemetry.contextLost(); set({ webgl: "lost" }); };
    const restored = () => set({ webgl: "ok" });
    c.addEventListener("webglcontextlost", lost); c.addEventListener("webglcontextrestored", restored);
    const t0 = performance.now(); telemetry.mark("sceneLoadMs", performance.now() - t0 + 1);
    return () => { c.removeEventListener("webglcontextlost", lost); c.removeEventListener("webglcontextrestored", restored); };
  }, [gl]);
  useFrame((st, dt) => {
    const s = get();
    const now = st.clock.elapsedTime * 1000;
    telemetry.frame(now);
    orchestrator.policy.reduced = s.reduced; orchestrator.policy.paused = s.motionPaused;
    orchestrator.tick(Math.min(100, dt * 1000));
    // the city rises with the story scroll, then finishes rising when the command center opens
    if (isIntro(s.view)) orchestrator.set("rise", [clamp(introScroll.f / 2.2)]);
    else { const r = orchestrator.get("rise")?.[0] ?? 0; if (r < 1 && !orchestrator.busy("rise")) orchestrator.to("rise", [1], 1400, "outCubic"); }
    // camera target from view / selected parcel / intro scroll
    const p = s.selected ? s.byId.get(s.selected) : null, c = p ? centerOf(p) : { x: CX, y: CY }, px = sx(c.x), pz = sz(c.y);
    let target: number[];
    if (isIntro(s.view)) { const f = introScroll.f; target = [55 - f * 18, 85 - f * 12, 125 - f * 14, 0, 0, 0]; }
    else if (p && isSite(s.view)) target = [px + 6.5, 8.5, pz + 14.5, px, 1.5, pz];
    else if (p && s.view === "neighborhood") target = [px + 17, 21, pz + 33, px, 0, pz];
    else target = [0, 75, 108, 0, 0, 2];
    const cur = orchestrator.get("cam");
    if (!cur) orchestrator.set("cam", target); else if (cur.some((v, i) => Math.abs(v - target[i]) > 1e-3) && !orchestrator.busy("cam")) orchestrator.to("cam", target, isIntro(s.view) ? 250 : s.view === "neighborhood" ? 1500 : 1700);
    else if (orchestrator.busy("cam") && cur.some((v, i) => Math.abs(v - target[i]) > 1e-3)) { /* mid-flight: retarget below */ }
    const cam = orchestrator.get("cam")!;
    camera.position.set(cam[0], cam[1], cam[2]); camera.lookAt(cam[3], cam[4], cam[5]);
    if (now - lastSample.current > 500) { lastSample.current = now; const i = gl.info; telemetry.sample({ calls: i.render.calls, triangles: i.render.triangles, points: i.render.points, geometries: i.memory.geometries, textures: i.memory.textures, programs: i.programs?.length ?? 0 }, city.parcels.length + (stress ? 50000 : 0)); }
  });
  return null;
}

export default function Scene() {
  const city = useApp((s) => s.city);
  const sprite = useMemo(() => (typeof document === "undefined" ? (null as unknown as THREE.Texture) : disc()), []);
  return (
    <Canvas className="globe" dpr={[1, 1.5]} camera={{ fov: 42, near: 0.1, far: 600, position: [55, 85, 125] }} gl={{ antialias: true, powerPreference: "high-performance", alpha: false }} onCreated={({ gl }) => { gl.setClearColor("#03050a"); }}>
      <fog attach="fog" args={["#03050a", 140, 320]} />
      <Lights />
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.02, 0]}><planeGeometry args={[400, 300]} /><meshBasicMaterial color="#0d1522" /></mesh>
      {city ? <><CityBlocks city={city} /><Roads city={city} /><Site city={city} sprite={sprite} /><Packets sprite={sprite} /><Rig city={city} /></> : null}
    </Canvas>
  );
}
export type { Parcel };
