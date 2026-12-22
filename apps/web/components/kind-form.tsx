"use client";
import { useTranslations } from "next-intl";
import { type FormEvent, type ReactNode, useState } from "react";
import type { z } from "zod";
import { useErrorText } from "@/lib/api";
import { SettingsFields, useSettingsForm } from "./settings-form";
import { Button } from "./ui/button";
import { DialogActions } from "./ui/dialog";
import { Field, Input } from "./ui/field";
import { Notice } from "./ui/parts";
import { Select } from "./ui/select";

type Given<K extends string> = { kind: K; name: string; settings: Record<string, unknown> };

/**
 * The form for one thing at another service: which kind it is, a name, and the
 * settings of that kind. What only some of them need comes in as children.
 */
export function KindForm<K extends string>({
  kinds,
  kindName,
  kindHint,
  of,
  current,
  first,
  onSubmit,
  onClose,
  busy,
  error,
  action,
  children,
}: {
  kinds: Record<K, z.ZodType>;
  kindName: (kind: K) => string;
  kindHint?: (kind: K) => ReactNode;
  /** Before the name of a field when a kind uses the word for something else. */
  of: string;
  current?: { kind: K; name: string; settings: Record<string, unknown>; hasSecret: boolean } | null;
  first?: K;
  onSubmit: (given: Given<K>, form: Record<string, string>) => void;
  onClose: () => void;
  busy: boolean;
  error: unknown;
  action?: string;
  children?: ReactNode | ((kind: K) => ReactNode);
}) {
  const common = useTranslations("common");
  const names = Object.keys(kinds) as K[];
  const [kind, setKind] = useState<K>(current?.kind ?? first ?? names[0]!);
  return (
    <div className="grid gap-4">
      {!current && names.length > 1 && (
        <Field label={common("kind")}>
          <Select
            label={common("kind")}
            value={kind}
            onChange={setKind}
            options={names.map((value) => ({ value, label: kindName(value) }))}
          />
        </Field>
      )}
      {kindHint && <div className="text-muted">{kindHint(kind)}</div>}
      <Fields
        key={kind}
        type={kinds[kind]}
        of={`${of}_${kind}`}
        name={current?.name ?? kindName(kind)}
        settings={current?.settings}
        kept={!!current?.hasSecret}
        onSubmit={(name, settings, form) => onSubmit({ kind, name, settings }, form)}
        {...{ onClose, busy, error, action: action ?? common("save") }}
      >
        {typeof children === "function" ? children(kind) : children}
      </Fields>
    </div>
  );
}

function Fields({
  type,
  of,
  name,
  settings,
  kept,
  onSubmit,
  onClose,
  busy,
  error,
  action,
  children,
}: {
  type: z.ZodType;
  of: string;
  name: string;
  settings: Record<string, unknown> | undefined;
  kept: boolean;
  onSubmit: (name: string, settings: Record<string, unknown>, form: Record<string, string>) => void;
  onClose: () => void;
  busy: boolean;
  error: unknown;
  action: string;
  children: ReactNode;
}) {
  const common = useTranslations("common");
  const text = useErrorText();
  const form = useSettingsForm(type, settings);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const { name = "", ...rest } = Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>;
    onSubmit(name, form.read(), rest);
  };
  return (
    <form onSubmit={submit} className="grid gap-4">
      {!!error && <Notice tone="bad">{text(error)}</Notice>}
      <Field label={common("name")}>
        <Input name="name" defaultValue={name} required maxLength={100} />
      </Field>
      <SettingsFields form={form} of={of} kept={kept} error={error} />
      {children}
      <DialogActions onCancel={onClose}>
        <Button type="submit" look="primary" busy={busy}>
          {action}
        </Button>
      </DialogActions>
    </form>
  );
}
