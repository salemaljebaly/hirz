"use client";
import { CSPProvider } from "@base-ui/react/csp-provider";
import { DirectionProvider } from "@base-ui/react/direction-provider";
import { QueryClientProvider } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { Toasts } from "@/components/ui/toast";
import { makeQueryClient } from "@/lib/api";

export function Providers({
  children,
  nonce,
  direction,
}: {
  children: ReactNode;
  nonce: string;
  direction: "ltr" | "rtl";
}) {
  const [queries] = useState(makeQueryClient);
  return (
    <CSPProvider nonce={nonce}>
      <DirectionProvider direction={direction}>
        <QueryClientProvider client={queries}>
          {children}
          <Toasts />
        </QueryClientProvider>
      </DirectionProvider>
    </CSPProvider>
  );
}
