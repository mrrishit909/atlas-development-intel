// Load test: concurrent HTTP clients on the read paths (including PostGIS bbox and radius queries), then N WebSocket progress
// streams held open through an analysis and a committee run.
// node tests/performance/load.ts [base] [httpClients] [seconds] [wsClients]
import WebSocket from "ws";

const [base = "http://127.0.0.1:8550", clients = "32", secs = "10", wsN = "2000"] = process.argv.slice(2);
const H = { authorization: "Bearer meridian-viewer-demo" }, OP = { authorization: "Bearer meridian-analyst-demo", "content-type": "application/json" };
const demo = (await (await fetch(`${base}/v1/parcels?district=CM-2&limit=500`, { headers: H })).json()).items.find((p: { address: string }) => p.address === "410 Cannery St").id as string;
const g = (await (await fetch(`${base}/v1/parcels/${demo}`, { headers: H })).json()).geometry.coordinates[0][0] as [number, number];
const first = await (await fetch(`${base}/v1/parcels/${demo}/analyses`, { headers: H })).json();
let analysisId = first.items[0]?.id as string | undefined;
if (!analysisId) analysisId = (await (await fetch(`${base}/v1/parcels/${demo}/analyze`, { method: "POST", headers: { ...OP, "idempotency-key": `load-seed-${Date.now()}` }, body: "{}" })).json()).analysisId;
const paths = ["/v1/parcels?limit=50", `/v1/parcels/${demo}`, `/v1/parcels/${demo}/neighbors?meters=300`, `/v1/parcels?bbox=${g[0] - 0.002},${g[1] - 0.002},${g[0] + 0.002},${g[1] + 0.002}&limit=200`, `/v1/parcels?district=CM-2&limit=200`, `/v1/analyses/${analysisId}`, `/v1/analyses/${analysisId}/agent-map`, "/v1/costs"];
const q = (a: number[], p: number) => a.sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(p * a.length))];

async function http() {
  const lat: number[] = []; let errors = 0, limited = 0;
  const end = Date.now() + +secs * 1000;
  await Promise.all(Array.from({ length: +clients }, async (_, c) => {
    for (let i = c; Date.now() < end; i++) {
      const t = performance.now();
      const r = await fetch(base + paths[i % paths.length], { headers: H }).catch(() => null);
      lat.push(performance.now() - t);
      if (!r) errors++; else if (r.status === 429) limited++; else if (r.status >= 400) errors++;
      await r?.arrayBuffer();
    }
  }));
  return { requests: lat.length, rps: Math.round(lat.length / +secs), p50: +q(lat, 0.5).toFixed(1), p95: +q(lat, 0.95).toFixed(1), p99: +q(lat, 0.99).toFixed(1), errors, rateLimited: limited };
}

async function ws() {
  const url = base.replace(/^http/, "ws") + `/v1/parcels/${demo}/stream`;
  let open = 0, failed = 0, messages = 0;
  const socks: WebSocket[] = [];
  const t0 = Date.now();
  await Promise.all(Array.from({ length: +wsN }, () => new Promise<void>((ok) => {
    const s = new WebSocket(url); socks.push(s);
    s.on("open", () => { open++; ok(); }); s.on("message", () => { messages++; }); s.on("error", () => { failed++; ok(); });
  })));
  const openedMs = Date.now() - t0;
  messages = 0;
  const t1 = performance.now();
  const a = await fetch(`${base}/v1/parcels/${demo}/analyze`, { method: "POST", headers: { ...OP, "idempotency-key": `load-an-${Date.now()}` }, body: "{}" });
  const analyzeMs = Math.round(performance.now() - t1);
  const id = (await a.json()).analysisId;
  const t2 = performance.now();
  const c = await fetch(`${base}/v1/analyses/${id}/convene`, { method: "POST", headers: { ...OP, "idempotency-key": `load-cv-${Date.now()}` }, body: "{}" });
  const conveneMs = Math.round(performance.now() - t2);
  await new Promise((r) => setTimeout(r, 1500));
  socks.forEach((s) => s.close());
  return { requested: +wsN, open, failed, openedInMs: openedMs, analyzeStatus: a.status, analyzeMs, conveneStatus: c.status, conveneMs, progressMessagesDelivered: messages, perSubscriber: open ? +(messages / open).toFixed(1) : 0 };
}

const h = await http();
const w = await ws();
console.log(JSON.stringify({ base, httpClients: +clients, seconds: +secs, http: h, websocket: w }, null, 1));
