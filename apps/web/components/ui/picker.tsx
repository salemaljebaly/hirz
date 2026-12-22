"use client";
import { Combobox } from "@base-ui/react/combobox";
import { Check, ChevronsUpDown } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { cn } from "@/lib/cn";
import { control } from "./field";

export type Choice = { value: string; label: string };

/**
 * One value out of a long list that is fetched when it is opened. What is not in
 * the list can be typed, so a list that cannot be read stops nobody.
 */
export function Picker({
  label,
  value,
  onChange,
  required,
  choices,
  loading,
  problem,
  onOpen,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  required?: boolean;
  choices: Choice[];
  loading: boolean;
  problem?: string | undefined;
  onOpen: () => void;
}) {
  const t = useTranslations("common");
  const [typed, setTyped] = useState("");
  const [known, setKnown] = useState<Choice>();
  const text = typed.trim();
  const own = text && !choices.some((one) => one.value === text || one.label === text);
  const items = own ? [...choices, { value: text, label: text }] : choices;
  const current = value
    ? (choices.find((one) => one.value === value) ?? (known?.value === value ? known : { value, label: value }))
    : null;
  return (
    <Combobox.Root
      items={items}
      value={current}
      isItemEqualToValue={(a, b) => a.value === b.value}
      onValueChange={(next) => {
        setKnown(next ?? undefined);
        onChange(next?.value ?? "");
      }}
      onInputValueChange={(next, { reason }) => setTyped(reason === "input-change" ? next : "")}
      onOpenChange={(open) => open && onOpen()}
      autoHighlight
      {...(required && { required })}
    >
      <Combobox.InputGroup className="relative" dir="ltr">
        <Combobox.Input className={cn(control, "h-9 pe-9")} aria-label={label} autoComplete="off" spellCheck={false} />
        <Combobox.Trigger
          aria-label={t("showChoices", { name: label })}
          className="absolute end-0 top-0 grid h-9 w-9 place-items-center rounded-lg"
        >
          <ChevronsUpDown className="size-3.5 text-faint" aria-hidden />
        </Combobox.Trigger>
      </Combobox.InputGroup>
      <Combobox.Portal>
        <Combobox.Positioner sideOffset={4} className="z-50">
          <Combobox.Popup className="popup max-h-72 w-(--anchor-width) overflow-y-auto p-1">
            <Combobox.Status className="px-2.5 text-[13px] text-muted not-empty:py-1.5">
              {loading ? t("loading") : problem}
            </Combobox.Status>
            <Combobox.Empty className="px-2.5 text-[13px] text-muted not-empty:py-1.5">
              {loading || problem ? null : t("typeIt")}
            </Combobox.Empty>
            <Combobox.List>
              {(one: Choice) => (
                <Combobox.Item
                  key={one.value}
                  value={one}
                  className="flex items-center gap-2 rounded-md px-2.5 py-1.5 outline-none data-highlighted:bg-hover"
                >
                  <span dir="ltr" className="grow truncate text-start">
                    {own && one.value === text ? t("use", { name: one.label }) : one.label}
                  </span>
                  <Combobox.ItemIndicator>
                    <Check className="size-4" aria-hidden />
                  </Combobox.ItemIndicator>
                </Combobox.Item>
              )}
            </Combobox.List>
          </Combobox.Popup>
        </Combobox.Positioner>
      </Combobox.Portal>
    </Combobox.Root>
  );
}
