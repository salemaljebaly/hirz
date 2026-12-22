import type { ReactNode } from "react";
import { ProjectGate } from "@/lib/project";

export default function ProjectLayout({ children }: { children: ReactNode }) {
  return <ProjectGate>{children}</ProjectGate>;
}
