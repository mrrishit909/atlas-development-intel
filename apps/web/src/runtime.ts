// Per-frame runtime that must not go through React: the motion orchestrator and telemetry. The store remains the source of
// truth; animations only render transitions between states it already holds.
import { Orchestrator } from "@atlas/motion";
import { Telemetry } from "@atlas/telemetry";

export const orchestrator = new Orchestrator();
export const telemetry = new Telemetry((s) => {
  const api = process.env.NEXT_PUBLIC_API_URL;
  if (api && typeof navigator !== "undefined") navigator.sendBeacon?.(`${api}/v1/telemetry`, new Blob([JSON.stringify(s)], { type: "application/json" }));
});
