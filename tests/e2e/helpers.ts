import { expect, type Page } from "@playwright/test";

export const state = (page: Page) => page.evaluate(() => {
  const h = (window as unknown as { __atlas?: { state: () => Record<string, unknown> } }).__atlas;
  if (!h) return { view: null, load: { status: "booting" } } as Record<string, unknown>;
  const s = h.state();
  const agents = s.agents as Record<string, { status: string; model: string; escalatedFrom?: string }>;
  const an = s.analysis as { status: string } | null;
  const rec = s.recommendation as { recommended: string; ranking: { programId: string; irr: number; adjustedIrr: number }[] } | null;
  return { view: s.view, load: s.load, feed: s.feed, stage: s.stage, selected: s.selected, runStatus: an?.status ?? null, findings: (s.findings as unknown[]).length, programs: (s.programs as { id: string }[]).map((p) => p.id), activeProgram: s.activeProgram, recommended: rec?.recommended ?? null, ranking: rec?.ranking ?? [], challenges: s.challenges, agents: Object.fromEntries(Object.entries(agents).map(([k, v]) => [k, { status: v.status, model: v.model, from: v.escalatedFrom ?? null }])), invocations: (s.invocations as { agent_name: string; model_alias: string; status: string; retry_count: number; escalated_from: string | null }[]).map((i) => [i.agent_name, i.model_alias, i.status, i.retry_count, i.escalated_from]), selectedFinding: s.selectedFinding, reduced: s.reduced, listView: s.listView, webgl: s.webgl, approval: s.approval ? { by: (s.approval as { approvedBy: string }).approvedBy } : null, layers: s.layers, sunHour: s.sunHour, what: s.what, panel: s.panel, faults: s.faults };
});
export async function ready(page: Page, url = "/") {
  await page.goto(url);
  await expect.poll(async () => (await state(page)).load, { timeout: 30_000 }).toMatchObject({ status: "ready" });
}
export async function done(page: Page, timeout = 60_000) {
  await expect.poll(async () => (await state(page)).stage, { timeout }).toBe("done");
}
/** Scene-side values the orchestrator holds (envelope height, massing slots): the rendered state the animation reached. */
export const rendered = (page: Page) => page.evaluate(() => (window as unknown as { __atlasMotion?: () => Record<string, number[]> }).__atlasMotion?.() ?? {});
