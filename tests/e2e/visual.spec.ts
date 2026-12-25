// Visual regression on key motion states (not just the first frame): the city half-risen in chapter 2, the site with the
// envelope and the recommended massing, and the agent map after the run.
import { expect, test } from "@playwright/test";
import { done, ready, state } from "./helpers.ts";

test.use({ reducedMotion: "reduce" }); // states land instantly, so each screenshot is of a settled state

test("intro rise, site with envelope and massing, agent map", async ({ page }) => {
  test.skip(process.platform !== "darwin", "Baselines are macOS renders: Linux CI substitutes other system fonts and draws WebGL with software GL, so a few percent of the pixels differ. Run this spec locally on macOS.");
  await ready(page);
  await page.getByLabel("Introduction").evaluate((el) => el.querySelectorAll("[data-chapter]")[1].scrollIntoView());
  await expect.poll(async () => (await state(page)).view).toBe("intro1");
  await page.waitForTimeout(800);
  await expect(page).toHaveScreenshot("intro-rise.png", { mask: [page.locator(".chapter")] });
  await ready(page, "/?run=1&p=a37ac294&prog=multifamily&rm=1");
  await done(page);
  await page.waitForTimeout(1200);
  await expect(page.locator(".globe-wrap")).toHaveScreenshot("site-multifamily.png");
  await page.getByRole("tab", { name: /^Mixed-use \+ height bonus/ }).click();
  await page.waitForTimeout(800);
  await expect(page.locator(".globe-wrap")).toHaveScreenshot("site-bonus.png");
  await page.getByRole("button", { name: "Agent map" }).click();
  await page.waitForTimeout(500);
  await expect(page.locator(".agentmap svg")).toHaveScreenshot("agent-map.png");
});
