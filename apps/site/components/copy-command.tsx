"use client";
import { useState } from "react";
import { command } from "@/lib/links";

export function CopyCommand({ copy, copied }: { copy: string; copied: string }) {
  const [done, setDone] = useState(false);
  return (
    <div className="command" dir="ltr">
      <pre>
        <code>{command}</code>
      </pre>
      <button
        type="button"
        onClick={async () => {
          await navigator.clipboard.writeText(command);
          setDone(true);
          setTimeout(() => setDone(false), 2000);
        }}
      >
        <span aria-live="polite">{done ? copied : copy}</span>
      </button>
    </div>
  );
}
