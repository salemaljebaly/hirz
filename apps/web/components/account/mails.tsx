"use client";
import { contract, noticeKinds } from "@hirz/contracts";
import { useTranslations } from "next-intl";
import { Toggle } from "@/components/ui/field";
import { Setting } from "@/components/ui/parts";
import { useApi, useChange } from "@/lib/api";

/** Everything is in the bell. This is about what also comes by mail. */
export function Mails() {
  const t = useTranslations("notices");
  const { data } = useApi(contract.notices.settings);
  const save = useChange(contract.notices.updateSettings);
  const without = save.isPending ? (save.variables?.body.withoutMail ?? []) : (data?.withoutMail ?? []);
  return (
    <div id="mails" className="scroll-mt-20">
      <Setting title={t("mails")} description={t("mailsText")}>
        <div className="grid gap-3">
          {noticeKinds.map((kind) => (
            <Toggle
              key={kind}
              label={<span className="font-normal">{t(`kinds.${kind}`)}</span>}
              disabled={!data}
              checked={!without.includes(kind)}
              onCheckedChange={(on) =>
                save.mutate({
                  body: { withoutMail: on ? without.filter((other) => other !== kind) : [...without, kind] },
                })
              }
            />
          ))}
        </div>
      </Setting>
    </div>
  );
}
