"use client";
import { type Answer, ApiError, contract } from "@hirz/contracts";
import type { OrganizationAction } from "@hirz/permissions";
import { usePathname, useRouter } from "next/navigation";
import { createContext, type ReactNode, useContext, useEffect } from "react";
import { Splash } from "@/components/shell/splash";
import { useApi, useErrorText } from "./api";

type Session = Answer<typeof contract.organizations.session> & {
  organization: NonNullable<Answer<typeof contract.organizations.session>["organization"]>;
};
const SessionContext = createContext<Session | null>(null);

/** Everything below this has a signed-in person inside an organisation. */
export function SessionGate({ children }: { children: ReactNode }) {
  const { data, error, refetch } = useApi(contract.organizations.session);
  const router = useRouter();
  const pathname = usePathname();
  const text = useErrorText();
  const signedOut = error instanceof ApiError && error.status === 401;
  const next = encodeURIComponent(pathname + (typeof location === "undefined" ? "" : location.search));
  const goTo = signedOut
    ? `/sign-in?next=${next}`
    : data && !data.organization
      ? "/welcome"
      : data?.needsSecondFactor && pathname !== "/account/second-factor"
        ? "/account/second-factor"
        : null;
  useEffect(() => {
    if (goTo) router.replace(goTo as "/");
  }, [goTo, router]);
  if (error && !signedOut && !data) return <Splash problem={text(error)} onRetry={() => void refetch()} />;
  if (!data?.organization || goTo) return <Splash />;
  return <SessionContext value={data as Session}>{children}</SessionContext>;
}
export function useSession() {
  const session = useContext(SessionContext);
  if (!session) throw new Error("useSession needs a SessionGate above it.");
  return { ...session, can: (action: OrganizationAction) => session.actions.includes(action) };
}
