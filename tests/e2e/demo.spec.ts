// Blueprint 03, the demo scenario, end to end, as an analyst would do it.
import { expect, test } from "@playwright/test";
import { done, ready, rendered, state } from "./helpers.ts";

test("story -> select a parcel -> dive -> agents in parallel -> envelope -> three programs -> finance -> morph -> layers -> committee -> approve + export", async ({ page }) => {
  await ready(page);
  // 1. the synthetic city is loaded; scrolling the story raises it from a flat grid, chapter by chapter
  await expect(page.getByRole("heading", { name: /A site is many disciplines/ })).toBeVisible();
  await expect(page.getByText(/parcels in a synthetic port city/)).toContainText("1,900");
  const r0 = (await rendered(page)).rise?.[0] ?? 0;
  const intro = page.getByLabel("Introduction");
  for (const n of [1, 2, 3]) {
    await intro.evaluate((el, k) => el.querySelectorAll("[data-chapter]")[k].scrollIntoView(), n);
    await expect.poll(async () => (await state(page)).view).toBe(`intro${n}`);
  }
  expect((await rendered(page)).rise[0]).toBeGreaterThan(r0 + 0.5);
  await expect(page.getByText(/tokens of findings instead of/)).toContainText("5,812");
  await page.getByRole("button", { name: "Open the workspace" }).click();
  await expect.poll(async () => (await state(page)).view).toBe("metro");
  await expect.poll(async () => (await rendered(page)).rise[0]).toBeGreaterThan(0.99);

  // 2. select the demo parcel: the camera dives from the metro to the neighbourhood
  const metroCam = (await rendered(page)).cam;
  await page.getByRole("button", { name: /410 Cannery St/ }).click();
  await expect.poll(async () => (await state(page)).view).toBe("neighborhood");
  await expect.poll(async () => { const c = (await rendered(page)).cam; return Math.hypot(c[0] - c[3], c[1] - c[4], c[2] - c[5]); }, { timeout: 15_000 }).toBeLessThan(45);
  expect(Math.hypot(metroCam[0] - metroCam[3], metroCam[1] - metroCam[4], metroCam[2] - metroCam[5])).toBeGreaterThan(100);

  // 3. analyze: five agents in parallel, then envelope, programs, pro formas, committee; the camera dives to the site
  await page.getByRole("button", { name: "Analyze parcel" }).first().click();
  await expect.poll(async () => (await state(page)).view).toBe("analyzing");
  await expect(page.getByRole("status", { name: "Workflow progress" })).toBeVisible();
  await done(page);
  const s = await state(page);
  expect(s.view).toBe("review");
  expect(s.findings).toBe(30); expect(s.programs).toEqual(["multifamily", "mixed-use", "mixed-use-bonus"]);
  const agents = s.agents as Record<string, { status: string; model: string; from: string | null }>;
  expect(agents["parcel-agent"]).toMatchObject({ status: "done", model: "haiku" }); expect(agents["mobility-agent"]).toMatchObject({ status: "done", model: "haiku" });
  expect(agents["zoning-agent"]).toMatchObject({ status: "done", model: "opus", from: "sonnet" }); // the only escalation: the bonus rule refers to a map
  for (const a of ["market-agent", "environment-agent", "design-scenario-agent", "financial-agent"]) expect(agents[a]).toMatchObject({ status: "done", model: "sonnet" });
  expect(agents["investment-committee-agent"]).toMatchObject({ status: "done", model: "opus" });
  expect(page.getByRole("status", { name: "Workflow progress" })).toContainText(/complete · 30 findings · 3 programs/);
  await expect.poll(async () => (await rendered(page)).cam[1], { timeout: 15_000 }).toBeLessThan(14); // at the site

  // 4. the zoning envelope extruded: 75 ft base + 20 ft bonus, from the calculator, cited
  await expect.poll(async () => (await rendered(page)).env, { timeout: 10_000 }).toEqual([expect.closeTo(22.86, 2), expect.closeTo(6.096, 2)]);
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  await expect(inspector.getByLabel("Envelope")).toContainText("75 ft + 20 ft bonus");
  await expect(inspector.getByLabel("Envelope")).toContainText("§33.CM2.210.C");
  await expect(inspector.getByLabel("Rejected programs")).toContainText("height 125 ft exceeds 95 ft");

  // 5. evidence packet of the escalated finding: the agent, the model it ran on, the rule it cites
  await page.getByRole("complementary", { name: "Parcels and findings" }).getByRole("button", { name: /height bonus/ }).click();
  await expect(inspector).toContainText("zoning-agent on opus (escalated from sonnet)");
  await expect(inspector).toContainText("§33.CM2.210.C");
  await expect(inspector).toContainText("Map 510-3");
  await expect.poll(() => page.url()).toContain("f=height-bonus");
  await inspector.getByRole("button", { name: "← back" }).click();

  // 6. three feasible programs; morph the massing from multifamily (5 floors) to mixed-use (6 floors) to the bonus (8)
  await expect.poll(async () => (await state(page)).activeProgram).toBe("mixed-use");
  const slotH = async (i: number) => ((await rendered(page))[`prog:${i}`] ?? [0, 0, 0, 0, 0, 0])[5];
  await expect.poll(() => slotH(5), { timeout: 10_000 }).toBeGreaterThan(0.1); await expect.poll(() => slotH(6), { timeout: 10_000 }).toBeLessThan(0.01);
  const irrOf = async () => Number(await inspector.getByLabel("Finance").locator("b span[data-value]").first().getAttribute("data-value"));
  await expect.poll(irrOf).toBeCloseTo(0.0949, 3);
  await page.getByRole("tab", { name: /^Multifamily/ }).click();
  await expect.poll(() => slotH(5), { timeout: 10_000 }).toBeLessThan(0.01); await expect.poll(() => slotH(4), { timeout: 10_000 }).toBeGreaterThan(0.1); // one floor fewer: the massing morphed
  await expect.poll(irrOf).toBeCloseTo(0.0847, 3); // and the metrics came along
  await page.getByRole("tab", { name: /^Mixed-use \+ height bonus/ }).click();
  await expect.poll(() => slotH(7), { timeout: 10_000 }).toBeGreaterThan(0.1);
  await expect.poll(irrOf).toBeCloseTo(0.088, 3);
  await page.getByRole("tab", { name: /^Mixed-use ★/ }).click();
  await expect.poll(irrOf).toBeCloseTo(0.0949, 3);

  // 7. financial what-if: rent -10% lowers the IRR to the value in the sensitivity grid; the committee's adjusted IRR stays beside it
  await inspector.getByLabel("Rent change").fill("-0.1");
  await expect.poll(irrOf).toBeLessThan(0.0949 - 0.015);
  await expect(inspector.getByLabel(/IRR sensitivity/)).toContainText("−10% rent".replace("−", "-"));
  await inspector.getByLabel("Rent change").fill("0");
  await expect.poll(irrOf).toBeCloseTo(0.0949, 3);

  // 8. spatial layers fade in over the same geometry: sun and shadow (with the hour), traffic, pedestrian access
  await page.getByRole("button", { name: "Sun and shadow" }).click();
  await expect.poll(async () => (await rendered(page))["lyr:sun"][0], { timeout: 8000 }).toBeGreaterThan(0.99);
  await page.getByLabel("Sun hour").fill("9");
  expect((await state(page)).sunHour).toBe(9);
  await page.getByRole("button", { name: "Traffic" }).click(); await page.getByRole("button", { name: "Pedestrian access" }).click();
  await expect.poll(async () => { const m = await rendered(page); return m["lyr:traffic"][0] > 0.99 && m["lyr:access"][0] > 0.99; }, { timeout: 8000 }).toBe(true);
  await expect.poll(() => page.url()).toContain("lyr=sun%2Ctraffic%2Caccess");

  // 9. the committee: three flagged assumptions, adjusted ranking, the evidence it asks for
  await expect(inspector.getByLabel("Investment committee")).toContainText("Mixed-use recommended, subject to 3 conditions");
  await expect(inspector.getByLabel("Ranking")).toContainText("Mixed-use");
  const c = s.challenges as { verdict: string; assumptionId: string; missingEvidence: string[] }[];
  expect(c.filter((x) => x.verdict === "unsupported").map((x) => x.assumptionId)).toEqual(["a-retail"]);
  expect(c.filter((x) => x.verdict === "weak").map((x) => x.assumptionId)).toEqual(["a-flood", "a-growth"]);
  await expect(inspector).toContainText("unsupported:"); await expect(inspector).toContainText("pre-leasing commitments");
  expect((s.ranking as { programId: string }[]).map((r) => r.programId)).toEqual(["mixed-use", "multifamily", "mixed-use-bonus"]);

  // 10. the agent map and the cost dashboard
  await page.getByRole("button", { name: "Agent map" }).click();
  const map = page.getByRole("region", { name: "Agent map" });
  await expect(map).toContainText("11 calls"); await expect(map.locator("tr.esc")).toContainText("escalated from sonnet");
  await page.getByRole("button", { name: "Costs" }).click();
  await expect(page.getByRole("region", { name: "Cost dashboard" })).toContainText("cost per run");
  await expect(page.getByRole("region", { name: "Cost dashboard" })).toContainText("1 S→O");
  await page.getByRole("button", { name: "Costs" }).click();

  // 11. approve: blocked until the unsupported assumption is acknowledged, then the committee memo is exported
  await inspector.getByRole("button", { name: /Approve and export \(3 flagged\)/ }).click();
  const dialog = page.getByRole("dialog", { name: "Approve the committee recommendation" });
  await dialog.getByRole("button", { name: "Approve and export" }).click();
  await expect(dialog.getByRole("alert")).toContainText("unsupported");
  await dialog.getByRole("checkbox").check();
  await dialog.getByRole("button", { name: "Approve and export" }).click();
  await expect(inspector).toContainText("Approved by sandbox-analyst");
  const href = await inspector.getByRole("link", { name: "Download the committee memo" }).getAttribute("href");
  const md = decodeURIComponent(href!.split(",")[1]);
  expect(md).toContain("# Investment committee memo: 410 Cannery St: Mixed-use recommended, subject to 3 conditions");
  expect(md).toContain("**unsupported**"); expect(md).toContain("| 1 | Mixed-use |"); expect(md).toContain("## Conditions");
  await expect.poll(async () => (await state(page)).view).toBe("approved");
  // the site is exportable as plain GeoJSON
  const geo = decodeURIComponent((await page.getByRole("link", { name: "Export site GeoJSON" }).getAttribute("href"))!.split(",")[1]);
  const gj = JSON.parse(geo);
  expect(gj.type).toBe("FeatureCollection"); expect(gj.features.length).toBeGreaterThan(20); expect(gj.features[0].geometry.type).toBe("Polygon");

  // the deep link restores the parcel, the run, the program, the layers, the sun hour and the what-if
  await ready(page, "/?run=1&p=a37ac294&prog=multifamily&lyr=sun&sun=9&what=-0.1,0.05&rm=1");
  await done(page);
  await expect.poll(async () => (await state(page)).activeProgram).toBe("multifamily");
  const t = await state(page);
  expect(t.selected).toMatch(/^a37ac294/); expect(t.layers).toMatchObject({ sun: true, traffic: false }); expect(t.sunHour).toBe(9); expect(t.what).toEqual([-0.1, 0.05]);
});
