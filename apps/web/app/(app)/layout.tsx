import type { ReactNode } from "react";
import { Shell } from "@/components/shell/shell";
import { SessionGate } from "@/lib/session";

export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <SessionGate>
      <Shell>{children}</Shell>
    </SessionGate>
  );
}
