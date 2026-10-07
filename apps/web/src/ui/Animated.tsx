"use client";
// A number that counts toward its target on the motion clock. The text under reduced motion (or paused motion) is the target
// immediately; data-value always carries the exact target so tests and screen readers never read a half-way number.
import { useEffect, useRef } from "react";
import { get } from "../store.ts";

export default function Animated({ value, format, ms = 700 }: { value: number; format: (x: number) => string; ms?: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const from = useRef(value);
  useEffect(() => {
    const el = ref.current; if (!el) return;
    const s = get();
    if (!Number.isFinite(value) || Number.isNaN(from.current) || s.reduced || s.motionPaused) { el.textContent = format(value); from.current = value; return; }
    const a = from.current, t0 = performance.now();
    let raf = 0;
    const step = (now: number) => { const f = Math.min(1, (now - t0) / ms), e = 1 - (1 - f) ** 3; el.textContent = format(a + (value - a) * e); if (f < 1) raf = requestAnimationFrame(step); else from.current = value; };
    raf = requestAnimationFrame(step);
    return () => { cancelAnimationFrame(raf); from.current = value; };
  }, [value, format, ms]);
  return <span ref={ref} data-value={Number.isFinite(value) ? value : "nan"}>{format(value)}</span>;
}
