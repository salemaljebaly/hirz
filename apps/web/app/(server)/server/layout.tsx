import type { ReactNode } from "react";
import { ServerShell } from "@/components/server/shell";

export default function ServerLayout({ children }: { children: ReactNode }) {
  return <ServerShell>{children}</ServerShell>;
}
