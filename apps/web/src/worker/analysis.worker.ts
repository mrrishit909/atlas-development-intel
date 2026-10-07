// Runs the multi-agent workflow off the main thread so the city keeps rendering while agents work.
import { analyze, convene, type City } from "@atlas/domain";
import type { FromWorker, ToWorker } from "./protocol.ts";

let city: City | null = null;
const cache = new Map();
const post = (m: FromWorker) => (self as unknown as Worker).postMessage(m);

self.onmessage = async (ev: MessageEvent<ToWorker>) => {
  const m = ev.data;
  if (m.type === "init") { const t0 = performance.now(); city = m.city; post({ type: "ready", n: city.parcels.length, ms: performance.now() - t0 }); return; }
  if (!city) return post({ type: "error", id: m.id, message: "no city loaded" });
  const onProgress = (progress: Parameters<NonNullable<Parameters<typeof analyze>[2]["onProgress"]>>[0]) => post({ type: "progress", id: m.id, progress });
  try {
    if (m.type === "analyze") post({ type: "analyze", id: m.id, result: await analyze(city, m.parcelId, { runId: m.runId, latencyScale: m.latencyScale, faults: m.faults, cache, onProgress }) });
    if (m.type === "convene") post({ type: "convene", id: m.id, result: await convene(city, m.analysis, { runId: m.runId, latencyScale: m.latencyScale, faults: m.faults, cache, onProgress }) });
  } catch (e) { post({ type: "error", id: m.id, message: (e as Error).message }); }
};
