"use client";
import { useTranslations } from "next-intl";
import { type ReactNode, useMemo, useState } from "react";
import { useConnections } from "@/components/connections/with-connection";
import { Dialog } from "@/components/ui/dialog";
import { Gallery } from "@/components/ui/gallery";

/** Choose what it is first, then the rest. What is connected already comes first. */
export function KindDialog<K extends string>({
  kinds,
  current,
  titles,
  onClose,
  children,
}: {
  kinds: Record<K, { title: string; connection?: readonly string[] }>;
  current?: { kind: K; name: string } | null;
  titles: { new: string; choose: string; find: string; one: (title: string) => string; text: ReactNode };
  onClose: () => void;
  children: (kind: K) => ReactNode;
}) {
  const t = useTranslations("services");
  const { items, has } = useConnections();
  const [kind, setKind] = useState(current?.kind);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `has` is made from the items
  const tiles = useMemo(
    () =>
      (Object.keys(kinds) as K[])
        .map((key) => {
          const { title, connection } = kinds[key];
          const hint = !connection
            ? undefined
            : !connection.length
              ? t("needsNothing")
              : has(connection)
                ? t("connected")
                : undefined;
          return { key, title, ...(hint && { hint }) };
        })
        .sort((a, b) => Number("hint" in b) - Number("hint" in a) || a.title.localeCompare(b.title)),
    [items, kinds, t],
  );
  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title={current?.name ?? (kind ? titles.one(kinds[kind].title) : titles.new)}
      description={kind ? titles.text : titles.choose}
    >
      {kind ? children(kind) : <Gallery label={titles.find} tiles={tiles} onPick={setKind} />}
    </Dialog>
  );
}
