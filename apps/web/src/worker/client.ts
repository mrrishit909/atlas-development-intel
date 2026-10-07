// Promise-based wrapper around the analysis worker.
import type { WorkflowProgress } from "@atlas/domain";
import type { FromWorker, ToWorker } from "./protocol.ts";

type Req<T extends ToWorker["type"]> = Omit<Extract<ToWorker, { type: T }>, "id" | "type">;
export class AnalysisClient {
  private w: Worker;
  private seq = 0;
  private waiting = new Map<number, { ok: (m: FromWorker) => void; err: (e: Error) => void; progress?: (p: WorkflowProgress) => void }>();
  ready: Promise<{ n: number; ms: number }>;

  constructor(init: Extract<ToWorker, { type: "init" }>) {
    this.w = new Worker(new URL("./analysis.worker.ts", import.meta.url), { type: "module" });
    let resolveReady!: (v: { n: number; ms: number }) => void;
    this.ready = new Promise((r) => (resolveReady = r));
    this.w.onmessage = (ev: MessageEvent<FromWorker>) => {
      const m = ev.data;
      if (m.type === "ready") return resolveReady(m);
      const h = this.waiting.get(m.id);
      if (!h) return;
      if (m.type === "progress") return h.progress?.(m.progress);
      this.waiting.delete(m.id);
      if (m.type === "error") h.err(new Error(m.message)); else h.ok(m);
    };
    this.w.postMessage(init);
  }
  private send<R extends FromWorker>(msg: Omit<ToWorker, "id">, progress?: (p: WorkflowProgress) => void) {
    const id = ++this.seq;
    return new Promise<R>((ok, err) => { this.waiting.set(id, { ok: ok as (m: FromWorker) => void, err, progress }); this.w.postMessage({ ...msg, id }); });
  }
  analyze(req: Req<"analyze">, progress?: (p: WorkflowProgress) => void) { return this.send<Extract<FromWorker, { type: "analyze" }>>({ ...req, type: "analyze" } as Omit<ToWorker, "id">, progress); }
  convene(req: Req<"convene">, progress?: (p: WorkflowProgress) => void) { return this.send<Extract<FromWorker, { type: "convene" }>>({ ...req, type: "convene" } as Omit<ToWorker, "id">, progress); }
  terminate() { this.w.terminate(); }
}
