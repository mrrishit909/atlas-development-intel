// Section 16: the stress scene (50,000 extra points on top of 1,900 parcel blocks) renders and reports its cost; budgets are
// recorded, not enforced, on software GL.
import { expect, test } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { done, ready, state } from "./helpers.ts";

test("stress scene renders, the workflow still runs, and the cost is reported", async ({ page }) => {
  await ready(page, "/?enter=1&p=a37ac294");
  await page.getByRole("button", { name: /Failure lab/ }).click();
  await page.getByRole("menuitem", { name: /Stress test: 50,000 extra points/ }).click();
  await page.getByRole("button", { name: "Telemetry" }).click();
  await page.waitForTimeout(3000);
  const t0 = performance.now();
  await page.getByRole("button", { name: "Analyze parcel" }).first().click();
  await done(page, 90_000);
  const analyzeMs = Math.round(performance.now() - t0);
  await page.waitForTimeout(2000);
  const t = await page.evaluate(() => (window as unknown as { __atlas: { telemetry: () => Record<string, unknown> } }).__atlas.telemetry());
  expect(t.objects).toBe(51900);
  expect((t.render as { points: number }).points).toBeGreaterThanOrEqual(50000);
  expect(t.fps as number).toBeGreaterThan(0);
  expect((await state(page)).findings).toBe(30);
  const js = await page.evaluate(() => performance.getEntriesByType("resource").filter((r) => r.name.endsWith(".js")).reduce((s, r) => s + (r as PerformanceResourceTiming).encodedBodySize, 0));
  mkdirSync("docs", { recursive: true });
  writeFileSync("docs/performance-e2e.json", JSON.stringify({ note: "headless Chrome with SwiftShader (software GL): FPS here is a floor, not the desktop GPU figure", ...t, analyzeMsWithSimulatedLatency: analyzeMs, jsBytesTransferred: js }, null, 1));
});
