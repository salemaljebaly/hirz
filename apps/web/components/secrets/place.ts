"use client";
import { useRouter, useSearchParams } from "next/navigation";
import { useProject } from "@/lib/project";

/** Where somebody stands is in the address, so a link and the back button work. */
export function usePlace() {
  const router = useRouter();
  const params = useSearchParams();
  const { slug, environments } = useProject();
  const wanted = params.get("environment");
  const environment = environments.find((e) => e.slug === wanted) ?? null;
  const path = params.get("path") ?? "/";
  const go = (next: { environment?: string | null; path?: string; find?: string }) => {
    const target = { environment: environment?.slug ?? null, path, find: "", ...next };
    const search = new URLSearchParams();
    if (target.environment) search.set("environment", target.environment);
    if (target.path !== "/") search.set("path", target.path);
    if (target.find) search.set("find", target.find);
    router.push(`/projects/${slug}${search.size ? `?${search}` : ""}`);
  };
  return { environment, path, find: params.get("find") ?? "", go };
}
export const join = (path: string, name: string) => (path === "/" ? `/${name}` : `${path}/${name}`);
