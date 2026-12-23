"use client";
import type { ComponentProps } from "react";

/** A form may be longer than the screen, and whoever sent it is at its end. What went wrong has to be seen there. */
const show = (box: HTMLDivElement | null) => {
  if (box?.closest("form")) box.scrollIntoView({ block: "nearest" });
};

export const Alert = (props: ComponentProps<"div">) => <div ref={show} role="alert" {...props} />;
