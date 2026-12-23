"use client";
import { Dialog as Base } from "@base-ui/react/dialog";
import { X } from "lucide-react";
import { useTranslations } from "next-intl";
import { type FormEvent, type ReactNode, useState } from "react";
import { cn } from "@/lib/cn";
import { Button, buttonStyle } from "./button";
import { Field, Input } from "./field";

export function Dialog({
  open,
  onClose,
  title,
  description,
  children,
  wide,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  wide?: boolean;
}) {
  const t = useTranslations("common");
  return (
    <Base.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <Base.Portal>
        <Base.Backdrop className="fixed inset-0 z-40 bg-black/40 transition-opacity data-ending-style:opacity-0 data-starting-style:opacity-0" />
        <Base.Popup
          className={cn(
            "popup fixed start-1/2 top-[8vh] z-40 flex max-h-[84vh] w-[calc(100vw-2rem)] -translate-x-1/2 flex-col rounded-2xl rtl:translate-x-1/2",
            wide ? "max-w-3xl" : "max-w-md",
          )}
        >
          <header className="flex items-start justify-between gap-4 px-6 pt-5 pb-1">
            <div className="grid gap-1">
              <Base.Title className="text-base font-semibold">{title}</Base.Title>
              {description && <Base.Description className="text-muted">{description}</Base.Description>}
            </div>
            <Base.Close aria-label={t("close")} className={cn(buttonStyle("ghost", "icon"), "-me-2")}>
              <X className="size-4" aria-hidden />
            </Base.Close>
          </header>
          <div className="overflow-y-auto px-6 pt-3 pb-6">{children}</div>
        </Base.Popup>
      </Base.Portal>
    </Base.Root>
  );
}

/** Buttons at the end of a form in a dialog: cancel first, the action last. */
export function DialogActions({ onCancel, children }: { onCancel: () => void; children: ReactNode }) {
  const t = useTranslations("common");
  return (
    <div className="mt-6 flex justify-end gap-2">
      <Button look="ghost" onClick={onCancel}>
        {t("cancel")}
      </Button>
      {children}
    </div>
  );
}

/** Asks before something that cannot be taken back. `type` makes the person type the name first. */
export function Confirm({
  open,
  onClose,
  title,
  description,
  action,
  busy,
  onConfirm,
  type,
  calm = false,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description: ReactNode;
  action: string;
  busy?: boolean;
  onConfirm: () => void;
  type?: string;
  /** Nothing is lost by it, so the button is not red. */
  calm?: boolean;
}) {
  const t = useTranslations("common");
  const [typed, setTyped] = useState("");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!type || typed === type) onConfirm();
  };
  return (
    <Dialog open={open} onClose={onClose} title={title} description={description}>
      <form onSubmit={submit}>
        {type && (
          <Field
            label={t.rich("typeToConfirm", {
              name: () => (
                <code dir="ltr" className="font-mono">
                  {type}
                </code>
              ),
            })}
          >
            <Input value={typed} onValueChange={setTyped} autoComplete="off" spellCheck={false} dir="ltr" />
          </Field>
        )}
        <DialogActions onCancel={onClose}>
          <Button
            type="submit"
            look={calm ? "primary" : "danger"}
            {...(busy !== undefined && { busy })}
            disabled={!!type && typed !== type}
          >
            {action}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
