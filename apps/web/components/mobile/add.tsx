"use client";
import { type Answer, ApiError, type BodyInput, contract, largestFile } from "@hirz/contracts";
import { X } from "lucide-react";
import { useTranslations } from "next-intl";
import { type FormEvent, useState } from "react";
import { Button, IconButton } from "@/components/ui/button";
import { DialogActions, Drawer } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/field";
import { FileDrop, FileName } from "@/components/ui/file";
import { Badge, Code, Notice } from "@/components/ui/parts";
import { Select } from "@/components/ui/select";
import { say } from "@/components/ui/toast";
import { call, fieldProblem, useChange, useErrorText } from "@/lib/api";
import { type GivenFile, readFile } from "@/lib/files";
import { useDates } from "@/lib/format";
import { useProject } from "@/lib/project";
import { FolderField } from "./folder";

type Seen = Answer<typeof contract.mobile.check>;
type Given = { id: number; file: GivenFile; seen: Seen; password: string; alias?: string };
type Android = NonNullable<BodyInput<typeof contract.mobile.android>>;
type Ios = NonNullable<BodyInput<typeof contract.mobile.ios>>;
let ids = 0;

const sent = ({ name, data }: GivenFile) => ({ name, data });
const ready = ({ seen, alias }: Given) =>
  seen.opened && seen.kind !== "unknown" && !(seen.kind === "keystore" && seen.keys.length > 1 && !alias);

/** Drop everything that signs the app. Each file is looked into, and says itself what it is. */
export function AddSigningFiles({
  environment,
  path,
  onClose,
}: {
  environment: string;
  path: string;
  onClose: () => void;
}) {
  const t = useTranslations("mobile.add");
  const words = useTranslations("mobile");
  const text = useErrorText();
  const project = useProject();
  const place = { project: project.slug };
  const [items, setItems] = useState<Given[]>([]);
  const [problem, setProblem] = useState<string>();
  const [looking, setLooking] = useState(false);
  const android = useChange(contract.mobile.android, { quiet: true });
  const ios = useChange(contract.mobile.ios, { quiet: true });
  const of = (kind: Seen["kind"]) => items.filter(({ seen }) => seen.kind === kind);
  const [keystore] = of("keystore");
  const [storeKey] = of("store-key");

  const look = (file: GivenFile, password: string) =>
    call(contract.mobile.check, { ...place, body: { file: sent(file), ...(password && { password }) } });
  const take = async (chosen: File[]) => {
    setProblem(undefined);
    if (chosen.some(({ size }) => size > largestFile)) return setProblem(t("tooLarge"));
    setLooking(true);
    try {
      const files = await Promise.all(chosen.map(readFile));
      const seen = await Promise.all(files.map((file) => look(file, "")));
      const more = files.map((file, i): Given => ({ id: ids++, file, seen: seen[i]!, password: "" }));
      // An app has one of each, only profiles are several: the last one that was chosen counts.
      setItems((now) =>
        [...now, ...more].filter(
          (one, i, all) =>
            !all
              .slice(i + 1)
              .some(({ seen, file }) =>
                seen.kind === "profile" || seen.kind === "unknown"
                  ? file.data === one.file.data
                  : seen.kind === one.seen.kind,
              ),
        ),
      );
    } catch (error) {
      setProblem(text(error));
    } finally {
      setLooking(false);
    }
  };
  const change = (id: number, next: Partial<Given>) =>
    setItems((now) => now.map((one) => (one.id === id ? { ...one, ...next } : one)));

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const at = { environment, path: String(form.get("path")) };
    const given = (name: string) => (form.get(name) ? { [name]: String(form.get(name)) } : {});
    const [certificate] = of("certificate");
    const [play] = of("play-account");
    const profiles = of("profile").map(({ file }) => sent(file));
    const forAndroid: Omit<Android, "environment"> = {
      ...(keystore && {
        ...{ keystore: sent(keystore.file), password: keystore.password },
        ...(keystore.alias && { alias: keystore.alias }),
        ...given("keyPassword"),
      }),
      ...(play && { play: sent(play.file) }),
    };
    const forIos: Omit<Ios, "environment"> = {
      ...(certificate && { certificate: sent(certificate.file), password: certificate.password }),
      ...(profiles.length && { profiles }),
      ...(storeKey && { storeKey: sent(storeKey.file), ...given("storeKeyId"), ...given("storeIssuer") }),
    };
    try {
      const answers = [];
      if (Object.keys(forAndroid).length)
        answers.push(await android.mutateAsync({ ...place, body: { ...at, ...forAndroid } }));
      if (Object.keys(forIos).length) answers.push(await ios.mutateAsync({ ...place, body: { ...at, ...forIos } }));
      say(
        answers.some(({ request }) => request)
          ? words("waits")
          : t(answers.some(({ commit }) => commit) ? "done" : "same"),
      );
      onClose();
    } catch {
      // What goes wrong is shown from the change that it went wrong in.
    }
  };
  const error = android.error ?? ios.error;
  const at = (field: string) => fieldProblem(error, field);
  const ownPassword = at("keyPassword");
  const folder = at("path");
  return (
    <Drawer open wide onClose={onClose} title={t("title")} description={t("text")}>
      <form onSubmit={submit} className="grid gap-5">
        {(problem || (!!error && !ownPassword && !folder)) && (
          <Notice tone="bad">{problem ?? <Told of={error} />}</Notice>
        )}
        <FileDrop multiple onFiles={take}>
          {t("drop")}
        </FileDrop>
        <span role="status" className="sr-only">
          {looking ? t("looking") : ""}
        </span>
        {items.length > 0 && (
          <ul className="grid gap-2">
            {items.map((one) => (
              <GivenRow
                key={one.id}
                of={one}
                look={look}
                onChange={(next) => change(one.id, next)}
                onRemove={() => setItems(items.filter(({ id }) => id !== one.id))}
              />
            ))}
          </ul>
        )}
        {keystore && ownPassword && (
          <Field label={t("keyPassword")} hint={t("keyPasswordHint")} error={ownPassword}>
            <Input name="keyPassword" type="password" autoComplete="off" required dir="ltr" />
          </Field>
        )}
        {storeKey && (
          <div className="fields">
            <Field label={t("keyId")} error={at("storeKeyId")}>
              <Input
                key={storeKey.id}
                name="storeKeyId"
                required
                defaultValue={storeKey.seen.keyId ?? ""}
                placeholder="2X9R4HXF34"
                dir="ltr"
                spellCheck={false}
              />
            </Field>
            <Field label={t("issuer")} hint={t("issuerHint")} error={at("storeIssuer")}>
              <Input name="storeIssuer" required dir="ltr" spellCheck={false} />
            </Field>
          </div>
        )}
        <FolderField path={path} error={folder} />
        <DialogActions onCancel={onClose}>
          <Button
            type="submit"
            look="primary"
            busy={looking || android.isPending || ios.isPending}
            disabled={!items.length || !items.every(ready)}
          >
            {t("action")}
          </Button>
        </DialogActions>
      </form>
    </Drawer>
  );
}

/** The server names what is wrong with a file better than the sentence for the code can. */
function Told({ of: error }: { of: unknown }) {
  const text = useErrorText();
  const problems =
    error instanceof ApiError ? (error.details.problems as { problem: string }[] | undefined) : undefined;
  return problems?.length ? problems.map(({ problem }) => problem).join(" ") : text(error);
}

function GivenRow({
  of: { file, seen, password, alias },
  look,
  onChange,
  onRemove,
}: {
  of: Given;
  look: (file: GivenFile, password: string) => Promise<Seen>;
  onChange: (next: Partial<Given>) => void;
  onRemove: () => void;
}) {
  const t = useTranslations("mobile.add");
  const words = useTranslations("mobile");
  const common = useTranslations("common");
  const text = useErrorText();
  const { day } = useDates();
  const [typed, setTyped] = useState(password);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const open = async () => {
    setBusy(true);
    setProblem(undefined);
    try {
      const again = await look(file, typed);
      if (again.opened) onChange({ seen: again, password: typed });
      else setProblem(t("wrongPassword"));
    } catch (error) {
      setProblem(text(error));
    } finally {
      setBusy(false);
    }
  };
  const [key] = seen.keys;
  const { profile } = seen;
  return (
    <li className="grid gap-3 rounded-lg border border-line p-3">
      <div className="flex items-center gap-2">
        <FileName file={file} className="grow" />
        <Badge tone={seen.kind === "unknown" ? "bad" : seen.opened ? "good" : "warn"}>{t(`kinds.${seen.kind}`)}</Badge>
        <IconButton
          label={common("removeOne", { name: file.name })}
          icon={<X className="size-4" />}
          onClick={onRemove}
        />
      </div>
      {seen.kind === "unknown" && <p className="text-[13px] text-bad">{t("unknown")}</p>}
      {!seen.opened && seen.kind !== "unknown" && (
        <Field label={t("password")} error={problem}>
          <div className="flex gap-2">
            <Input
              type="password"
              autoComplete="off"
              autoFocus
              value={typed}
              onValueChange={setTyped}
              dir="ltr"
              // The form around it is not sent before every file is open.
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                event.preventDefault();
                void open();
              }}
            />
            <Button busy={busy} disabled={!typed} onClick={open}>
              {t("open")}
            </Button>
          </div>
        </Field>
      )}
      {seen.opened && seen.keys.length > 1 && (
        <Field label={t("alias")}>
          <Select
            label={t("alias")}
            value={alias ?? null}
            onChange={(next) => onChange({ alias: next })}
            placeholder={t("aliasChoose")}
            options={seen.keys.flatMap(({ alias, owner }) =>
              alias ? [{ value: alias, label: alias, hint: owner }] : [],
            )}
          />
        </Field>
      )}
      {seen.opened && seen.keys.length === 1 && key && (
        <p className="text-[13px] text-muted">
          <bdi>{key.owner}</bdi> · {t("goodUntil", { day: day(key.until) })}
        </p>
      )}
      {profile && (
        <p className="flex flex-wrap items-center gap-x-1.5 text-[13px] text-muted">
          <Code>{profile.app}</Code> · {words(`profileKinds.${profile.kind}`)} ·{" "}
          {t("goodUntil", { day: day(profile.until) })}
        </p>
      )}
      {seen.account && <Code className="text-muted">{seen.account}</Code>}
    </li>
  );
}
