"use client";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

/** The open tab is in the address, so a link or a reload comes back to it. */
export function useView<T extends string>(first: T): [T, (view: T) => void] {
  const router = useRouter();
  const pathname = usePathname();
  const params = new URLSearchParams(useSearchParams());
  const set = (view: T) => {
    params.set("view", view);
    router.replace(`${pathname}?${params}` as "/", { scroll: false });
  };
  return [(params.get("view") as T | null) ?? first, set];
}
