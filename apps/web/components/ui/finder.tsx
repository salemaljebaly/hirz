"use client";
import { Autocomplete } from "@base-ui/react/autocomplete";
import { Dialog } from "@base-ui/react/dialog";
import { CornerDownLeft, Search } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

export type Entry = {
  id: string;
  title: string;
  hint?: string;
  icon: ReactNode;
  words?: string;
  run: () => void;
};
export type Section = { value: string; items: Entry[] };

/** A box to find things from the keyboard. Ctrl K opens it, and so does the event with this name. */
export function Finder({ event, children }: { event: string; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const show = () => setOpen(true);
    const keys = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== "k" || !(e.metaKey || e.ctrlKey)) return;
      e.preventDefault();
      setOpen((now) => !now);
    };
    addEventListener(event, show);
    addEventListener("keydown", keys);
    return () => {
      removeEventListener(event, show);
      removeEventListener("keydown", keys);
    };
  }, [event]);
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-black/40" />
        <Dialog.Popup className="popup fixed start-1/2 top-[12vh] z-40 w-[calc(100vw-2rem)] max-w-xl -translate-x-1/2 overflow-hidden rounded-2xl rtl:translate-x-1/2">
          {children(() => setOpen(false))}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function FinderList({
  title,
  placeholder,
  nothing,
  sections,
  text,
  onText,
  close,
}: {
  title: string;
  placeholder: string;
  nothing: string;
  sections: Section[];
  text: string;
  onText: (text: string) => void;
  close: () => void;
}) {
  return (
    <Autocomplete.Root
      items={sections}
      open
      inline
      autoHighlight="always"
      keepHighlight
      filter={null}
      value={text}
      onValueChange={onText}
      itemToStringValue={(item: Entry) => item.title}
    >
      <Dialog.Title className="sr-only">{title}</Dialog.Title>
      <div className="flex items-center gap-3 border-b border-line px-4">
        <Search className="size-4 text-faint" aria-hidden />
        <Autocomplete.Input
          aria-label={title}
          placeholder={placeholder}
          className="h-12 grow bg-transparent text-[15px] outline-none placeholder:text-faint"
        />
      </div>
      <Autocomplete.Empty className="px-4 empty:hidden">
        <p className="py-8 text-center text-muted">{nothing}</p>
      </Autocomplete.Empty>
      <Autocomplete.List className="max-h-[50vh] overflow-y-auto p-2 empty:p-0">
        {(section: Section) => (
          <Autocomplete.Group key={section.value} items={section.items} className="pb-1">
            <Autocomplete.GroupLabel className="px-2.5 pt-2 pb-1 text-[12px] text-muted">
              {section.value}
            </Autocomplete.GroupLabel>
            <Autocomplete.Collection>
              {(item: Entry) => (
                <Autocomplete.Item
                  key={item.id}
                  value={item}
                  onClick={() => {
                    close();
                    item.run();
                  }}
                  className="group flex items-center gap-3 rounded-lg px-2.5 py-2 outline-none data-highlighted:bg-hover [&_svg]:size-4 [&_svg]:text-muted"
                >
                  {item.icon}
                  <span className="grow truncate">{item.title}</span>
                  {item.hint && (
                    <span dir="ltr" className="text-[12px] text-muted">
                      {item.hint}
                    </span>
                  )}
                  <CornerDownLeft className="flip hidden group-data-highlighted:block" aria-hidden />
                </Autocomplete.Item>
              )}
            </Autocomplete.Collection>
          </Autocomplete.Group>
        )}
      </Autocomplete.List>
    </Autocomplete.Root>
  );
}
