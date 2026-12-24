"use client";
import { useEffect, useRef } from "react";

const cell = 104;
const turn = Math.PI / 4;

/** The star of the logo as one closed line. The gaps between its neighbours become the crosses of old tilework. */
function star() {
  const path = new Path2D();
  const outer = cell / 2;
  const inner = (outer * Math.cos(turn)) / Math.cos(turn / 2);
  for (let point = 0; point < 16; point++) {
    const angle = (point * turn) / 2;
    const reach = point % 2 ? inner : outer;
    path.lineTo(Math.cos(angle) * reach, Math.sin(angle) * reach);
  }
  path.closePath();
  return path;
}

/**
 * A wall of stars. A wave goes over it now and then, and each star turns by one eighth, after which it
 * looks the same again. Stars near the pointer light up. It rests while nobody can see it.
 */
export function Pattern() {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const element = canvas.current;
    const pen = element?.getContext("2d");
    if (!element || !pen) return;
    const shape = star();
    const calm = matchMedia("(prefers-reduced-motion: reduce)");
    const pointer = { x: -999, y: -999 };
    let frame = 0;
    let seen = false;
    const draw = (now: number) => {
      const { clientWidth: width, clientHeight: height } = element;
      const sharp = Math.min(devicePixelRatio, 2);
      if (element.width !== Math.round(width * sharp) || element.height !== Math.round(height * sharp)) {
        element.width = Math.round(width * sharp);
        element.height = Math.round(height * sharp);
      }
      pen.setTransform(sharp, 0, 0, sharp, 0, 0);
      pen.clearRect(0, 0, width, height);
      pen.strokeStyle = pen.fillStyle = "#fff";
      const columns = Math.ceil(width / cell / 2);
      for (let row = 0; row * cell < height + cell; row++)
        for (let column = -columns; column <= columns; column++) {
          const x = width / 2 + column * cell;
          const y = row * cell + cell / 2;
          const waited = calm.matches ? 1 : (now / 8000 - Math.hypot(column, row - 1) * 0.055 + 9) % 1;
          const part = Math.min(1, waited / 0.2);
          const eased = part * part * (3 - 2 * part);
          const near = Math.max(0, 1 - Math.hypot(pointer.x - x, pointer.y - y) / 190);
          pen.save();
          pen.translate(x, y);
          pen.rotate(eased * turn + near * 0.35);
          pen.globalAlpha = 0.2 + near * 0.35;
          pen.stroke(shape);
          pen.globalAlpha = Math.sin(Math.PI * part) * 0.09 + near * 0.2;
          pen.fill(shape);
          pen.restore();
        }
      frame = seen && !calm.matches ? requestAnimationFrame(draw) : 0;
    };
    const wake = () => {
      frame ||= requestAnimationFrame(draw);
    };
    const move = (event: PointerEvent) => {
      const box = element.getBoundingClientRect();
      pointer.x = event.clientX - box.left;
      pointer.y = event.clientY - box.top;
    };
    const watcher = new IntersectionObserver(([entry]) => {
      seen = !!entry?.isIntersecting;
      if (seen) wake();
    });
    watcher.observe(element);
    addEventListener("pointermove", move, { passive: true });
    addEventListener("resize", wake);
    calm.addEventListener("change", wake);
    return () => {
      cancelAnimationFrame(frame);
      watcher.disconnect();
      removeEventListener("pointermove", move);
      removeEventListener("resize", wake);
      calm.removeEventListener("change", wake);
    };
  }, []);
  return <canvas ref={canvas} className="pattern" />;
}
