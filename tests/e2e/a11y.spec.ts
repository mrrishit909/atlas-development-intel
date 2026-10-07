// Reduced motion keeps every fact and task and lands every state instantly; keyboard alone can run the core flow; the list
// view replaces the canvas.
import { expect, test } from "@playwright/test";
import { done, ready, rendered, state } from "./helpers.ts";

test.use({ reducedMotion: "reduce" });

test("reduced motion: instant states, no travel, same information, same workflow", async ({ page }) => {
  await ready(page);
  expect((await state(page)).reduced).toBe(true);
  await page.getByRole("button", { name: "Analyze the demo parcel now" }).click();
  await done(page);
  const s = await state(page);
  expect(s.findings).toBe(30); expect(s.programs).toHaveLength(3);
  // the envelope and the massing are at their targets with no tween in between
  const m = await rendered(page);
  expect(m.env[0]).toBeCloseTo(22.86, 2); expect(m.env[1]).toBeCloseTo(6.096, 2); expect(m.rise[0]).toBe(1);
  expect(m["prog:5"][5]).toBeGreaterThan(0.1); expect(m["prog:6"][5]).toBeLessThan(0.01);
  await page.getByRole("tab", { name: /^Multifamily/ }).click();
  await expect.poll(async () => (await rendered(page))["prog:5"][5]).toBeLessThan(0.01);
  await page.getByRole("button", { name: "Sun and shadow" }).click();
  await expect.poll(async () => (await rendered(page))["lyr:sun"][0], { timeout: 3000 }).toBe(1); // no fade under reduced motion
  await expect(page.getByRole("complementary", { name: "Inspector" })).toContainText("unsupported:");
  await expect(page.getByRole("complementary", { name: "Parcels and findings" })).toContainText("30 from");
});

test("keyboard only: select via link, analyze, step findings, programs, layers, agent map, list view, back out", async ({ page }) => {
  await ready(page, "/?enter=1&p=a37ac294");
  await expect.poll(async () => (await state(page)).view).toBe("neighborhood");
  await page.keyboard.press("i");
  await done(page);
  await page.keyboard.press("]");
  const first = (await state(page)).selectedFinding;
  expect(first).toBeTruthy();
  await page.keyboard.press("]");
  await expect.poll(async () => (await state(page)).selectedFinding).not.toBe(first);
  await page.keyboard.press("Escape");
  await page.keyboard.press("3");
  await expect.poll(async () => (await state(page)).activeProgram).toBe("mixed-use-bonus");
  await page.keyboard.press("s"); await page.keyboard.press("t"); await page.keyboard.press("v");
  expect((await state(page)).layers).toEqual({ sun: true, traffic: true, access: true });
  await page.keyboard.press("a");
  await expect(page.getByRole("region", { name: "Agent map" })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.keyboard.press("l");
  const list = page.getByRole("main", { name: "List view" });
  await expect(list.getByRole("table").first()).toBeVisible();
  await expect(list).toContainText("Programs and pro formas (3)");
  await expect(list).toContainText("Assumptions and committee verdicts (7)");
  await expect(list).toContainText("Findings (27)");
  await expect(list).toContainText("Zoning envelope");
  await page.keyboard.press("l");
  const unnamed = await page.locator("button:visible").evaluateAll((bs) => bs.filter((b) => !(b.textContent ?? "").trim() && !b.getAttribute("aria-label")).length);
  expect(unnamed).toBe(0);
  await page.keyboard.press("?");
  await expect(page.getByRole("dialog", { name: "Keyboard" })).toBeVisible();
});
