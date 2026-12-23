"use client";
import { type Answer, ApiError, type CallArguments, client, type Route } from "@hirz/contracts";
import {
  keepPreviousData,
  QueryClient,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useLocale, useTranslations } from "next-intl";
import { useCallback } from "react";
import { complain } from "@/components/ui/toast";

export const call = client({ url: "" });

export const makeQueryClient = () =>
  new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 10_000,
        // A refusal does not change by asking again.
        retry: (count, error) => count < 2 && !(error instanceof ApiError && error.status > 0 && error.status < 500),
      },
    },
  });

const keyOf = (route: Route, input: unknown) => [route.path, route.method, input ?? null];
type Options<R extends Route> = {
  enabled?: boolean;
  refetchInterval?: number | ((answer: Answer<R> | undefined) => number | false);
  keep?: boolean;
};

/** Reads one route. The key is the route itself, so two screens share one answer. */
export function useApi<R extends Route>(route: R, input?: CallArguments<R>[0], options: Options<R> = {}) {
  const { enabled = true, refetchInterval, keep } = options;
  return useQuery<Answer<R>>({
    queryKey: keyOf(route, input),
    queryFn: ({ signal }) => call(route, ...([input, { signal }] as unknown as CallArguments<R>)),
    enabled,
    ...(keep && { placeholderData: keepPreviousData as never }),
    ...(refetchInterval !== undefined && {
      refetchInterval:
        typeof refetchInterval === "function"
          ? (query: { state: { data: unknown } }) => refetchInterval(query.state.data as Answer<R> | undefined)
          : refetchInterval,
    }),
  });
}

/** Reads a long list page by page. */
export function usePages<R extends Route>(route: R, input: Record<string, unknown> = {}, refetchInterval?: number) {
  type Item = Answer<R> extends { items: (infer T)[] } ? T : never;
  const { query = {}, ...params } = input as { query?: Record<string, unknown> };
  const result = useInfiniteQuery({
    queryKey: [...keyOf(route, input), "pages"],
    queryFn: ({ pageParam, signal }) =>
      call(
        route,
        ...([{ ...params, query: { ...query, after: pageParam } }, { signal }] as unknown as CallArguments<R>),
      ) as Promise<{ items: Item[]; next: string | null }>,
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.next ?? undefined,
    placeholderData: keepPreviousData,
    ...(refetchInterval && { refetchInterval }),
  });
  return {
    rows: result.data?.pages.flatMap((page) => page.items) ?? [],
    loading: result.isPending,
    error: result.error,
    retry: () => void result.refetch(),
    more: result.hasNextPage,
    loadingMore: result.isFetchingNextPage,
    onMore: () => void result.fetchNextPage(),
  };
}

/** The sentence for an error, in the language of the person. */
export function useErrorText() {
  const t = useTranslations("errors");
  const locale = useLocale();
  return useCallback(
    (error: unknown): string => {
      if (!(error instanceof ApiError)) return t("failed");
      // The server speaks English and knows more; other languages get the sentence for the code.
      if (locale === "en" && error.message) return error.message;
      return t(error.code);
    },
    [t, locale],
  );
}

/**
 * Loads what is on the screen again after a change. A first answer that is still
 * on its way was asked for before the change, and the library would take it as the new one.
 */
export async function refresh(queries: QueryClient) {
  await queries.cancelQueries({ predicate: ({ state }) => state.data === undefined && state.fetchStatus !== "idle" });
  await queries.invalidateQueries();
}

/** Changes something, then refreshes what is on the screen. Problems are said once, in a toast. */
export function useChange<R extends Route>(
  route: R,
  options: { onDone?: (answer: Answer<R>) => void; quiet?: boolean } = {},
) {
  const queries = useQueryClient();
  const text = useErrorText();
  return useMutation<Answer<R>, unknown, CallArguments<R>[0]>({
    mutationFn: (input) =>
      call(route, ...([input, { idempotencyKey: crypto.randomUUID() }] as unknown as CallArguments<R>)),
    onSuccess: async (answer) => {
      options.onDone?.(answer);
      await refresh(queries);
    },
    onError: (error) => {
      if (!options.quiet) complain(text(error), error instanceof ApiError ? error.requestId : undefined);
    },
  });
}

/** The problem of one field, from an answer that named the field. */
export function fieldProblem(error: unknown, field: string) {
  if (!(error instanceof ApiError)) return;
  const problems = error.details.problems as { field: string; problem: string }[] | undefined;
  return problems?.find((p) => p.field === `body.${field}`)?.problem;
}
