"use client";
import { Dialog as Base } from "@base-ui/react/dialog";
import { X } from "lucide-react";
import { useTranslations } from "next-intl";
import { type FormEvent, type ReactNode, useRef, useState } from "react";
import { cn } from "@/lib/cn";
import { Button, buttonStyle } from "./button";
import { Field, Input } from "./field";

const fillable = "input:not([type=hidden], [type=file], [readonly], :disabled), textarea, [role=combobox]";

/**
 * The one window of the dashboard, at the side of the screen: a form, the details of one thing, a question, or what is
 * shown once. The page stays in sight behind the overlay. One that opens from another lies on it, with an overlay too.
 */
export function Drawer({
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
  const frame = useRef<HTMLDivElement>(null);
  // One can type at once. On a phone the keyboard would hide half of it, so there nothing opens by itself.
  const first = (by: string) =>
    (by !== "touch" && frame.current?.querySelector<HTMLElement>(fillable)) || frame.current;
  return (
    <Base.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <Base.Portal>
        <Base.Backdrop forceRender className="overlay" />
        <Base.Popup
          ref={frame}
          initialFocus={first}
          className={cn(
            "drawer fixed inset-y-0 end-0 z-40 flex w-full flex-col outline-none",
            wide ? "max-w-3xl" : "max-w-lg",
          )}
        >
          <header className="flex items-start justify-between gap-4 px-6 pt-5 pb-1">
            <div className="grid gap-1">
              <Base.Title className="text-base font-semibold">{title}</Base.Title>
              {description && <Base.Description className="text-muted">{description}</Base.Description>}
            </div>
            <Base.Close data-close aria-label={t("close")} className={cn(buttonStyle("ghost", "icon"), "-me-2")}>
              <X className="size-4" aria-hidden />
            </Base.Close>
          </header>
          <div className="min-h-0 overflow-y-auto px-6 pt-3 pb-6">{children}</div>
        </Base.Popup>
      </Base.Portal>
    </Base.Root>
  );
}

/** Buttons at the end of a form: cancel first, the action last. They stay in sight however long it is. */
export function DialogActions({
  onCancel,
  cancel,
  children,
}: {
  onCancel: () => void;
  /** Another word for the first button, where nothing is cancelled. */
  cancel?: string;
  children: ReactNode;
}) {
  const t = useTranslations("common");
  return (
    <div className="sticky -bottom-6 -mx-6 mt-6 -mb-6 flex justify-end gap-2 border-line border-t bg-raised px-6 py-4">
      <Button look="ghost" onClick={onCancel}>
        {cancel ?? t("cancel")}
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
    <Drawer open={open} onClose={onClose} title={title} description={description}>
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
    </Drawer>
  );
}
