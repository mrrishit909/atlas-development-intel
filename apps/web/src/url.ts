// Deep links: the product state that matters is in the query string, so any view can be shared and restored.
export interface LinkState { enter?: boolean; run?: boolean; p?: string; prog?: string; f?: string; panel?: "agents" | "costs"; view?: "list"; rm?: boolean; stage?: "review" | "approved"; lyr?: string[]; sun?: number; what?: [number, number] }
const PROGS = ["multifamily", "mixed-use", "mixed-use-bonus"];
const LAYERS = ["sun", "traffic", "access"];

export function readLink(search: string): LinkState {
  const q = new URLSearchParams(search);
  const s: LinkState = {};
  if (q.get("enter") === "1") s.enter = true;
  if (q.get("run") === "1") s.run = true;
  const p = q.get("p"); if (p && /^[0-9a-f-]{8,36}$/.test(p)) s.p = p;
  const prog = q.get("prog"); if (prog && PROGS.includes(prog)) s.prog = prog;
  const f = q.get("f"); if (f && /^[a-z0-9-]{3,48}$/.test(f)) s.f = f;
  const pn = q.get("panel"); if (pn === "agents" || pn === "costs") s.panel = pn;
  if (q.get("view") === "list") s.view = "list";
  if (q.get("rm") === "1") s.rm = true;
  const st = q.get("stage"); if (st === "review" || st === "approved") s.stage = st;
  const l = q.get("lyr"); if (l) s.lyr = l.split(",").filter((x) => LAYERS.includes(x));
  const sun = Number(q.get("sun")); if (q.get("sun") !== null && Number.isFinite(sun) && sun >= 6 && sun <= 20) s.sun = sun;
  const w = q.get("what"); if (w) { const [a, b] = w.split(",").map(Number); if (Number.isFinite(a) && Number.isFinite(b) && Math.abs(a) <= 0.3 && Math.abs(b) <= 0.3) s.what = [a, b]; }
  return s;
}

export function writeLink(s: LinkState): string {
  const q = new URLSearchParams();
  if (s.run) q.set("run", "1"); else if (s.enter) q.set("enter", "1");
  if (s.stage) q.set("stage", s.stage);
  if (s.p) q.set("p", s.p.slice(0, 8));
  if (s.prog) q.set("prog", s.prog);
  if (s.f) q.set("f", s.f);
  if (s.lyr?.length) q.set("lyr", s.lyr.join(","));
  if (s.sun !== undefined) q.set("sun", String(s.sun));
  if (s.what && (s.what[0] || s.what[1])) q.set("what", s.what.join(","));
  if (s.panel) q.set("panel", s.panel);
  if (s.view) q.set("view", s.view);
  if (s.rm) q.set("rm", "1");
  const str = q.toString();
  return str ? `?${str}` : "";
}
