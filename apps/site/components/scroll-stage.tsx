"use client";
import { type ComponentProps, useEffect, useRef } from "react";

/**
 * Tells the drawings inside how far the reader has scrolled, as `--p` from 0 to 1.
 * `pinned` counts while the section is taller than the window and passes behind it,
 * otherwise from the moment it comes in until its middle has passed the middle.
 * Without JavaScript, and for people who asked for less motion, `--p` stays 1: the finished picture.
 */
export function ScrollStage({ pinned = false, ...props }: ComponentProps<"section"> & { pinned?: boolean }) {
  const section = useRef<HTMLElement>(null);
  useEffect(() => {
    const element = section.current;
    if (!element) return;
    const calm = matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0;
    const draw = () => {
      frame = 0;
      const { top, height } = element.getBoundingClientRect();
      const passed = pinned ? -top / (height - innerHeight) : (innerHeight - top) / (innerHeight / 2 + height / 2);
      element.style.setProperty("--p", calm.matches ? "1" : Math.min(1, Math.max(0, passed)).toFixed(4));
    };
    const ask = () => {
      frame ||= requestAnimationFrame(draw);
    };
    draw();
    addEventListener("scroll", ask, { passive: true });
    addEventListener("resize", ask);
    calm.addEventListener("change", ask);
    return () => {
      cancelAnimationFrame(frame);
      removeEventListener("scroll", ask);
      removeEventListener("resize", ask);
      calm.removeEventListener("change", ask);
    };
  }, [pinned]);
  return <section ref={section} {...props} />;
}
