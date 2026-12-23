import { createPrivateKey, randomBytes, X509Certificate } from "node:crypto";
import type { ConnectionSettings } from "@hirz/contracts";
import { ask, type Fetch, ProviderError, renewing, slashless, soon, trusting } from "../http";
import { named, pemsOf } from "../sync";
import { authorityName, type Bundle, type Destination, delivering, nameOf, until } from "./delivery";

const title = "Palo Alto Networks";
const device = "/config/devices/entry[@name='localhost.localdomain']";
const safe = (text: string) => text.replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`);
const field = (xml: string, name: string) => new RegExp(`<${name}(?: [^>]*)?>([^<]*)</${name}>`).exec(xml)?.[1];
const isGone = (error: unknown) => error instanceof ProviderError && (error.code === "7" || error.code === "gone");
type Fields = Record<string, string>;

export function paloAltoConnection({ url, user, password, ca }: ConnectionSettings<"palo-alto">, send: Fetch) {
  const call = trusting(send, ca);
  const address = `${slashless(url)}/api/`;
  /** It answers in XML, and says 200 also when it refuses. */
  const post = async (query: Fields, body: BodyInit, headers: Fields = {}) => {
    const search = new URLSearchParams(query);
    const at = search.size ? `${address}?${search}` : address;
    const xml = await ask(
      title,
      () => call(at, { method: "POST", headers, body, signal: soon(60) }),
      (response) => response.text(),
    );
    const [, status, , code = ""] =
      /<response status\s*=\s*["'](\w+)["'](\s+code\s*=\s*["'](\d+)["'])?/.exec(xml) ?? [];
    if (status === "success") return xml;
    if (!status)
      throw new ProviderError(title, 0, "no_answer", `${title} answered with something that cannot be read.`);
    const said = [...xml.matchAll(/<line>(?:<!\[CDATA\[)?([^<\]]+)/g)].map(([, line]) => line!.trim()).join(" ");
    if (code === "403" || code === "16" || code === "22")
      throw new ProviderError(
        title,
        code === "16" ? 403 : 401,
        code,
        `${title} refused: it does not accept the credential, or the account may not do this (${code}).`,
      );
    const reason = said || (field(xml, "msg") ?? "");
    const gone = code === "7" || /no such node/i.test(reason);
    throw new ProviderError(
      title,
      gone ? 404 : 400,
      gone ? "gone" : code || "refused",
      `${title} refused: ${reason.slice(0, 250) || code}.`,
    );
  };
  const key = renewing(async () => {
    const xml = await post({}, new URLSearchParams({ type: "keygen", user, password }));
    const value = field(xml, "key");
    if (!value) throw new ProviderError(title, 0, "no_answer", `${title} gave no key.`);
    return { value, until: Date.now() + 3_600_000 };
  });
  const own = async () => ({ "x-pan-key": (await key()).value });
  const api = async (fields: Fields) => post({}, new URLSearchParams(fields), await own());
  const read = (xpath: string, action: "show" | "get" = "show") =>
    api({ type: "config", action, xpath }).catch((error) => {
      if (!isGone(error)) throw error;
      return "";
    });
  /** What the entries of a list are called, without what is in them. */
  const names = async (xpath: string) =>
    [...(await read(`${xpath}/entry/@name`, "get")).matchAll(/<entry name="([^"]+)"/g)].map(([, name]) => name!);
  /** Work that takes minutes. It answers with a number, and somebody asks how that one is doing. */
  const finished = async (xml: string) => {
    const job = field(xml, "job");
    // There was nothing to do.
    if (!job) return;
    await until(title, 480, async () => {
      const now = await api({ type: "op", cmd: `<show><jobs><id>${safe(job)}</id></jobs></show>` });
      if (field(now, "status") !== "FIN") return;
      if (field(now, "result") === "OK") return true;
      const said = [...now.matchAll(/<line>(?:<!\[CDATA\[)?([^<\]]+)/g)].map(([, line]) => line!.trim()).join(" ");
      throw new ProviderError(
        title,
        400,
        "commit_failed",
        `${title} did not take the change: ${said.slice(0, 250) || "the commit failed"}.`,
      );
    });
  };
  return {
    api,
    read,
    names,
    async import(query: Fields, name: string, text: string) {
      const form = new FormData();
      form.set("file", new Blob([text]), name);
      await post({ type: "import", format: "pem", "certificate-name": name, ...query }, form, await own());
    },
    /** Only what this account has changed. The work of others that is not finished stays as it is. */
    async commit(template: string | undefined, push: boolean) {
      const mine = `<commit><partial><admin><member>${safe(user)}</member></admin></partial></commit>`;
      await finished(await api({ type: "commit", action: "partial", cmd: mine }));
      if (!template || !push) return;
      for (const name of await names(`${device}/template-stack`)) {
        const members = await read(`${device}/template-stack/entry[@name='${safe(name)}']/templates`);
        if (!members.includes(`>${safe(template)}</member>`)) continue;
        const cmd = `<commit-all><template-stack><name>${safe(name)}</name></template-stack></commit-all>`;
        await finished(await api({ type: "commit", action: "all", cmd }));
      }
    },
    async check() {
      const xml = await api({ type: "op", cmd: "<show><system><info></info></system></show>" });
      return `${user} (${field(xml, "hostname") ?? field(xml, "model") ?? title})`;
    },
  };
}
type PaloAlto = ReturnType<typeof paloAltoConnection>;
type Target = { name?: string | undefined; template?: string | undefined; push: boolean };
type Profile = { profile: string; vsys?: string | undefined };

/** Where things lie: on the device itself, or in a template of Panorama. */
const rootOf = (template: string | undefined) =>
  template ? `${device}/template/entry[@name='${safe(template)}']/config` : "/config";
const profilesAt = (template: string | undefined, vsys: string | undefined) =>
  vsys
    ? `${rootOf(template)}${device.replace("/config", "")}/vsys/entry[@name='${vsys}']/ssl-tls-service-profile`
    : `${rootOf(template)}/shared/ssl-tls-service-profile`;

function place(service: PaloAlto, { name: base, template, push }: Target, shows?: Profile): Destination {
  const { api, read, commit } = service;
  const at = (name: string) => `${rootOf(template)}/shared/certificate/entry[@name='${safe(name)}']`;
  const pemOf = (xml: string) => field(xml, "public-key")?.trim();
  const where = template ? { "target-tpl": template } : undefined;
  const same = (pem: string | undefined, other: string) =>
    !!pem && new X509Certificate(pem).fingerprint256 === new X509Certificate(other).fingerprint256;
  const profileAt = shows && `${profilesAt(template, shows.vsys)}/entry[@name='${safe(shows.profile)}']`;
  return {
    async serving() {
      const name = profileAt ? field(await read(profileAt), "certificate") : base!;
      const pem = name && pemOf(await read(at(name)));
      return name ? (pem ? { name, pem } : profileAt ? { name } : undefined) : undefined;
    },
    async put(bundle: Bundle) {
      const name = shows ? nameOf(base, bundle) : base!;
      for (const pem of pemsOf(bundle.chain)) {
        const above = authorityName(new X509Certificate(pem).fingerprint256.replaceAll(":", "").toLowerCase());
        if (!pemOf(await read(at(above), "get")))
          await service.import({ category: "certificate", ...where }, above, `${pem}\n`);
      }
      if (!same(pemOf(await read(at(name), "get")), bundle.certificate)) {
        // The device wants a password for the key, although nobody needs it afterwards.
        const passphrase = randomBytes(18).toString("base64url");
        const key = createPrivateKey(bundle.key).export({
          ...{ type: "pkcs8", format: "pem", cipher: "aes-256-cbc", passphrase },
        }) as string;
        const text = `${bundle.certificate.trim()}\n${key}`;
        await service.import({ category: "keypair", passphrase, ...where }, name, text);
      }
      return { name };
    },
    async use({ name }) {
      if (profileAt)
        await api({
          ...{ type: "config", action: "set", xpath: profileAt },
          element: `<certificate>${safe(String(name))}</certificate>`,
        });
      await commit(template, push);
    },
    ...(shows && {
      async remove({ name }) {
        const xpath = at(String(name));
        if (!pemOf(await read(xpath, "get"))) return;
        await api({ type: "config", action: "delete", xpath });
        await commit(template, push);
      },
    }),
  };
}
const templates = async ({ names }: PaloAlto) => named(await names(`${device}/template`));
export const paloAltoDelivery = delivering<PaloAlto, "palo-alto-networks">("palo-alto-networks", {
  to: (service, settings) => place(service, settings),
  choices: { template: templates },
});
export const paloAltoProfileDelivery = delivering<PaloAlto, "palo-alto-networks-ssl-tls-profile">(
  "palo-alto-networks-ssl-tls-profile",
  {
    to: (service, settings) => place(service, settings, settings),
    choices: {
      template: templates,
      profile: async ({ names }, { template, vsys }) => named(await names(profilesAt(template, vsys))),
    },
  },
);
