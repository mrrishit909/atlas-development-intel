// Messages between the page and the analysis worker. The worker runs the same `analyze()` / `convene()` workflow as the API, on
// the bundled synthetic city, with simulated provider latency scaled so each agent is visible for a moment.
import type { AnalysisResult, City, CommitteeResult, WorkflowProgress } from "@atlas/domain";
import type { Fault } from "@atlas/agents";

export type ToWorker =
  | { type: "init"; city: City }
  | { type: "analyze"; id: number; runId: string; parcelId: string; faults: Fault[]; latencyScale: number }
  | { type: "convene"; id: number; runId: string; analysis: AnalysisResult; faults: Fault[]; latencyScale: number };

export type FromWorker =
  | { type: "ready"; n: number; ms: number }
  | { type: "progress"; id: number; progress: WorkflowProgress }
  | { type: "analyze"; id: number; result: AnalysisResult }
  | { type: "convene"; id: number; result: CommitteeResult }
  | { type: "error"; id: number; message: string };
