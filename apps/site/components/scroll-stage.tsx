"use client";
import { type ComponentProps, useEffect, useRef } from "react";

/**
 * Tells the drawings inside how far the reader has scrolled, as `--p` from 0 to 1.
 * A section much taller than the window counts while it passes behind it. Any other one
 * counts from the moment it comes in until its middle has passed the middle.
 * It follows the wheel softly, a little behind, so that a drawing glides instead of jumping.
 * Without JavaScript, and for people who asked for less motion, `--p` stays 1: the finished picture.
 */
export function ScrollStage(props: ComponentProps<"section">) {
  const section = useRef<HTMLElement>(null);
  useEffect(() => {
    const element = section.current;
    if (!element) return;
    const calm = matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0;
    let shown = -1;
    let last = 0;
    const draw = (now: number) => {
      const { top, height } = element.getBoundingClientRect();
      const passed =
        height > innerHeight * 1.6
          ? -top / (height - innerHeight)
          : (innerHeight - top) / (innerHeight / 2 + height / 2);
      const goal = calm.matches ? 1 : Math.min(1, Math.max(0, passed));
      const waited = last ? Math.min(now - last, 64) : 16;
      if (shown < 0 || calm.matches) shown = goal;
      else shown += (goal - shown) * (1 - Math.exp(-waited / 110));
      if (Math.abs(goal - shown) < 0.0008) shown = goal;
      element.style.setProperty("--p", shown.toFixed(4));
      last = shown === goal ? 0 : now;
      frame = shown === goal ? 0 : requestAnimationFrame(draw);
    };
    const ask = () => {
      frame ||= requestAnimationFrame(draw);
    };
    draw(0);
    addEventListener("scroll", ask, { passive: true });
    addEventListener("resize", ask);
    calm.addEventListener("change", ask);
    return () => {
      cancelAnimationFrame(frame);
      removeEventListener("scroll", ask);
      removeEventListener("resize", ask);
      calm.removeEventListener("change", ask);
    };
  }, []);
  return <section ref={section} {...props} />;
}
