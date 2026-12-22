import Link from "next/link";
import type { ReactNode } from "react";
import { AuthFooter } from "@/components/auth-footer";
import { Mark } from "@/components/ui/mark";

export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="grid min-h-dvh grid-rows-[1fr_auto] justify-items-center px-4">
      <main className="grid w-full max-w-sm content-center gap-7 py-10">
        <Link href="/" className="flex items-center gap-2.5 justify-self-start text-lg font-semibold">
          <Mark className="size-7" />
          Hirz
        </Link>
        {children}
      </main>
      <AuthFooter />
    </div>
  );
}
