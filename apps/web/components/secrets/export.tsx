"use client";
import { contract } from "@hirz/contracts";
import { type Format, formats, print } from "@hirz/formats";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { DialogActions, Drawer } from "@/components/ui/dialog";
import { Checkbox, Field } from "@/components/ui/field";
import { Select } from "@/components/ui/select";
import { complain } from "@/components/ui/toast";
import { call, useErrorText } from "@/lib/api";
import { useProject } from "@/lib/project";
import { saveFile } from "@/lib/save-file";
import { usePlace } from "./place";

const names: Record<Format, string> = { env: ".env", json: "JSON", yaml: "YAML", csv: "CSV" };

export function ExportFile({ onClose }: { onClose: () => void }) {
  const t = useTranslations("secrets.export");
  const text = useErrorText();
  const project = useProject();
  const place = usePlace();
  const [environment, setEnvironment] = useState(place.environment?.slug ?? project.environments[0]?.slug ?? "");
  const [format, setFormat] = useState<Format>("env");
  const [resolve, setResolve] = useState(true);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      const { items } = await call(contract.secrets.list, {
        project: project.slug,
        query: { environment, path: place.path, reveal: true, resolve },
      });
      const content = print(
        items.map(({ name, value, comment }) => ({
          name,
          value: value ?? "",
          ...(comment && { comment }),
        })),
        format,
      );
      saveFile(`${project.slug}-${environment}.${format}`, content);
      onClose();
    } catch (error) {
      complain(text(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Drawer open onClose={onClose} title={t("title")} description={t("text")}>
      <div className="grid gap-4">
        <Field label={t("environment")}>
          <Select
            label={t("environment")}
            value={environment}
            onChange={setEnvironment}
            options={project.environments.map((e) => ({ value: e.slug, label: e.name }))}
          />
        </Field>
        <Field label={t("format")}>
          <Select
            label={t("format")}
            value={format}
            onChange={setFormat}
            options={formats.map((f) => ({ value: f, label: names[f] }))}
          />
        </Field>
        <Checkbox checked={resolve} onCheckedChange={setResolve} label={t("resolve")} />
      </div>
      <DialogActions onCancel={onClose}>
        <Button look="primary" busy={busy} onClick={save}>
          {t("action")}
        </Button>
      </DialogActions>
    </Drawer>
  );
}
