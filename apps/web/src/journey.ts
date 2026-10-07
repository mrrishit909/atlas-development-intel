// The product's view states as a deterministic machine (packages/motion). The store asks the machine which view follows an
// event; the scene then animates the camera toward the target of that view: metro -> neighborhood -> site. Reduced motion
// changes how fast, never where.
import { transition, type MachineDef } from "@atlas/motion";

export type View = "intro0" | "intro1" | "intro2" | "intro3" | "metro" | "neighborhood" | "site" | "analyzing" | "review" | "approved";
export type JourneyEvent = { type: "CHAPTER"; n: number } | { type: "ENTER" } | { type: "SELECT" } | { type: "DESELECT" } | { type: "ZOOM" } | { type: "RUN" } | { type: "DONE" } | { type: "APPROVE" } | { type: "RESET" };

const intro = (n: number): View => (["intro0", "intro1", "intro2", "intro3"] as const)[Math.max(0, Math.min(3, n))];
const introState = { on: { CHAPTER: (e: { n: number }) => intro(e.n), ENTER: "metro" as View, RUN: "analyzing" as View } };
const picked = { SELECT: "neighborhood" as View, DESELECT: "metro" as View, RUN: "analyzing" as View };

export const journey: MachineDef<View, JourneyEvent> = {
  initial: "intro0",
  states: {
    intro0: introState, intro1: introState, intro2: introState, intro3: introState,
    metro: { on: { SELECT: "neighborhood", RUN: "analyzing", CHAPTER: (e) => intro(e.n) } },
    neighborhood: { on: { ...picked, ZOOM: "site" } },
    site: { on: { ...picked, ZOOM: "neighborhood" } },
    analyzing: { on: { DONE: "review", RESET: "neighborhood" } },
    review: { on: { ...picked, APPROVE: "approved" } },
    approved: { on: picked },
  },
};
export const next = (v: View, e: JourneyEvent) => transition(journey, v, e);
export const isIntro = (v: View) => v.startsWith("intro");
export const isSite = (v: View) => v === "site" || v === "analyzing" || v === "review" || v === "approved";
