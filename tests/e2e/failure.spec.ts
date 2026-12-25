// The realistic failure cases are demonstrable and recover: a 429 storm on the cheap tiers (retries, then escalation), a
// market-agent provider outage (partial run, the committee still convenes and flags what depends on it), the city data store
// going down, and GPU context loss.
import { expect, test } from "@playwright/test";
import { done, ready, state } from "./helpers.ts";
// Chrome on the Linux CI runner sometimes crashes the tab ("This page couldn't load") right after a WebGL context is
// lost on purpose; the app's own handler only flips a flag. On CI these tests get two retries and must still pass.
test.describe.configure({ retries: process.env.CI ? 2 : 0 });

const DEMO = "/?enter=1&p=a37ac294";

test("429 storm on haiku and sonnet: retries, escalation, the run still completes", async ({ page }) => {
  await ready(page, DEMO);
  await page.getByRole("button", { name: /Failure lab/ }).click();
  await page.getByRole("menuitem", { name: /429 storm/ }).click();
  await expect(page.getByText(/fault armed: rate_limited on haiku/)).toBeVisible();
  await page.getByRole("button", { name: "Analyze parcel" }).first().click();
  await done(page, 90_000);
  const s = await state(page);
  expect(s.findings).toBe(30); expect(s.runStatus).toBe("complete");
  const inv = s.invocations as [string, string, string, number, string | null][];
  expect(inv.some(([, , status, retries]) => status === "failed" && retries >= 1)).toBe(true); // mobility or parcel on haiku gave up after 2 attempts
  expect(inv.some(([, , status, , from]) => status === "success" && from !== null)).toBe(true); // and the escalated call answered
  await page.getByRole("button", { name: "Agent map" }).click();
  await expect(page.getByRole("region", { name: "Agent map" })).toContainText("rate_limited");
});

test("market-agent outage: a partial run, the committee still convenes and marks the dependent assumptions unsupported; the next run recovers", async ({ page }) => {
  await ready(page, DEMO);
  await page.getByRole("button", { name: /Failure lab/ }).click();
  await page.getByRole("menuitem", { name: /market-agent provider outage/ }).click();
  await page.getByRole("button", { name: "Analyze parcel" }).first().click();
  await done(page, 90_000);
  const s = await state(page);
  const agents = s.agents as Record<string, { status: string; model: string }>;
  expect(agents["market-agent"]).toMatchObject({ status: "failed", model: "opus" }); // every tier failed
  expect(s.runStatus).toBe("partial");
  await expect(page.getByRole("status", { name: "Workflow progress" })).toContainText("partial");
  const un = (s.challenges as { verdict: string }[]).filter((c) => c.verdict === "unsupported").length;
  expect(un).toBeGreaterThanOrEqual(4);
  await page.getByRole("button", { name: /Failure lab/ }).click();
  await page.getByRole("menuitem", { name: "Disarm faults" }).click();
  await expect(page.getByText(/fault armed/)).toHaveCount(0);
  await page.getByRole("button", { name: "Analyze again" }).click();
  await done(page, 90_000);
  expect((await state(page)).runStatus).toBe("complete");
});

test("city data outage: backoff retries, the last good city stays usable, recovery", async ({ page }) => {
  await ready(page, "/?enter=1");
  await page.getByRole("button", { name: /Failure lab/ }).click();
  await page.getByRole("menuitem", { name: "Cut the city data store" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "City data unavailable" })).toBeVisible({ timeout: 10_000 });
  await expect.poll(async () => ((await state(page)).feed as { status: string }).status).toBe("retrying");
  await page.getByRole("button", { name: /410 Cannery St/ }).click(); // still usable while down
  await page.getByRole("button", { name: "Analyze parcel" }).first().click();
  await done(page);
  await page.getByRole("button", { name: /Failure lab/ }).click();
  await page.getByRole("menuitem", { name: "Restore the city data store" }).click();
  await expect(page.getByText(/City data recovered/).first()).toBeVisible({ timeout: 40_000 });
  expect(((await state(page)).load as { status: string }).status).toBe("ready");
  expect((await state(page)).findings).toBe(30); // the run survived the reload
});

test("GPU context loss falls back to the list view and comes back", async ({ page }) => {
  await ready(page, "/?enter=1");
  const ok = await page.evaluate(() => !!document.querySelector<HTMLCanvasElement>(".globe canvas")?.getContext("webgl2")?.getExtension("WEBGL_lose_context"));
  test.skip(!ok, "no WEBGL_lose_context in this browser");
  await page.evaluate(() => { (window as unknown as { __lose: unknown }).__lose = document.querySelector<HTMLCanvasElement>(".globe canvas")!.getContext("webgl2")!.getExtension("WEBGL_lose_context"); (window as unknown as { __lose: { loseContext(): void } }).__lose.loseContext(); });
  await expect.poll(async () => (await state(page)).webgl).toBe("lost");
  await expect(page.getByRole("main", { name: "List view" })).toContainText("GPU context was lost");
  await page.evaluate(() => (window as unknown as { __lose: { restoreContext(): void } }).__lose.restoreContext());
  await expect.poll(async () => (await state(page)).webgl).toBe("ok");
});
