import type { ConnectionSettings } from "@hirz/contracts";
import { type Fetch, orNone, renewing, rest, slashless, trusting } from "../http";
import { delivering, isCurve, nameOf, type Shown } from "./delivery";

const title = "F5 BIG-IP";
type File = { fingerprint?: string; serialNumber?: string; expirationDate?: number; keyType?: string; name: string };
export function f5Connection(settings: ConnectionSettings<"f5">, send: Fetch) {
  const { url, user, password, provider, ca } = settings;
  const call = trusting(send, ca);
  const base = slashless(url);
  const token = renewing(async () => {
    const signIn = rest(title, base, {}, call);
    const body = { username: user, password, loginProviderName: provider };
    type Answer = { token: { token: string; timeout?: number } };
    const { token } = await signIn<Answer>("POST", "/mgmt/shared/authn/login", body);
    return { token: token.token, until: Date.now() + (token.timeout ?? 1200) * 1000 };
  });
  const api = rest(title, base, async () => ({ "x-f5-auth-token": (await token()).token }), call);
  return {
    api,
    async check() {
      await api("GET", "/mgmt/tm/sys/version");
      return user;
    },
  };
}
type F5 = ReturnType<typeof f5Connection>;
type Entry = { name: string; cert: string; key: string; chain?: string };
type Ref = { cert: string; key: string; chain?: string };
const list = { client: "client-ssl", server: "server-ssl" } as const;

export const f5Delivery = delivering<F5, "f5-big-ip">("f5-big-ip", {
  to({ api }, { partition, profile, side, name: base }, { id, keyKind }) {
    const at = (path: string) => path.replaceAll("/", "~");
    const own = (name: string) => `/${partition}/${name}`;
    const profileAt =
      profile && `/mgmt/tm/ltm/profile/${list[side]}/${at(profile.startsWith("/") ? profile : own(profile))}`;
    const save = () => api("POST", "/mgmt/tm/sys/config", { command: "save" });
    const fileAt = (kind: "cert" | "key", path: string) => `/mgmt/tm/sys/file/ssl-${kind}/${at(path)}`;
    const file = (path: string) => orNone(api<File>("GET", fileAt("cert", path)));
    const shown = (path: string, found: File | undefined): Shown | undefined =>
      found && {
        name: path,
        sha256: found.fingerprint?.replace(/^SHA256\//i, ""),
        serial: found.serialNumber,
        endsAt: found.expirationDate ? new Date(found.expirationDate * 1000) : undefined,
      };
    const upload = (name: string, text: string) => {
      const { length } = Buffer.from(text);
      const headers = {
        "content-type": "application/octet-stream",
        "content-range": `0-${length - 1}/${length}`,
      };
      return api("POST", `/mgmt/shared/file-transfer/uploads/${name}`, text, { headers });
    };
    /** The one of a profile that shows the same kind of key. A profile has room for one of each. */
    const sameKind = async (entries: Entry[], ours: string[] = []) => {
      const mine = entries.find(({ cert }) => ours.includes(cert));
      if (mine) return mine;
      for (const entry of entries) {
        const kind = (await file(entry.cert))?.keyType ?? "rsa-public";
        if (kind.startsWith("ec") === isCurve(keyKind)) return entry;
      }
      return;
    };
    const read = () => api<{ certKeyChain?: Entry[]; cert?: string }>("GET", profileAt!);
    return {
      async serving(last) {
        if (!profileAt) return shown(own(`${base}.crt`), await file(own(`${base}.crt`)));
        const { certKeyChain = [], cert } = await read();
        const path = side === "server" ? cert : (await sameKind(certKeyChain, last && [last.cert as string]))?.cert;
        return path && path !== "none" ? shown(path, await file(path)) : undefined;
      },
      async put(bundle) {
        const name = profile ? nameOf(base, bundle) : base!;
        const parts = [
          { kind: "cert", name: `${name}.crt`, text: bundle.certificate },
          { kind: "key", name: `${name}.key`, text: bundle.key },
          ...(bundle.chain ? [{ kind: "cert", name: `${name}-chain.crt`, text: bundle.chain } as const] : []),
        ] as const;
        const [cert, key, chain] = parts.map((one) => own(one.name));
        const temporary = (one: { name: string }) => `${id}-${one.name}`;
        try {
          for (const one of parts) await upload(temporary(one), one.text);
          // All of it changes at one moment, or nothing does. A key without its certificate would break the profile.
          const { transId } = await api<{ transId: number }>("POST", "/mgmt/tm/transaction", {});
          const headers = { "x-f5-rest-coordination-id": String(transId) };
          for (const one of parts) {
            const path = own(one.name);
            const sourcePath = `file:/var/config/rest/downloads/${temporary(one)}`;
            const there = await orNone(api("GET", fileAt(one.kind, path)));
            if (there) await api("PATCH", fileAt(one.kind, path), { sourcePath }, { headers });
            else
              await api(
                "POST",
                `/mgmt/tm/sys/file/ssl-${one.kind}`,
                { name: one.name, partition, sourcePath },
                { headers },
              );
          }
          await api("PATCH", `/mgmt/tm/transaction/${transId}`, { state: "VALIDATING" });
        } finally {
          // What was sent stays in a folder of the device. The key does not have to.
          await upload(temporary(parts[1]), "-").catch(() => undefined);
        }
        if (!profile) await save();
        return { cert, key, ...(chain && { chain }) };
      },
      ...(profileAt && {
        async use(now, old) {
          const { cert, key, chain = "none" } = now as Ref;
          if (side === "server") await api("PATCH", profileAt, { cert, key, chain });
          else {
            const { certKeyChain = [] } = await read();
            const was = await sameKind(certKeyChain, [cert, ...old.map((one) => one.cert as string)]);
            const next = { name: was?.name ?? `hirz_${id.slice(0, 8)}`, cert, key, chain };
            const entries = certKeyChain
              .filter((one) => one !== was)
              .map(({ name, cert, key, chain }) => ({ name, cert, key, chain: chain ?? "none" }));
            await api("PATCH", profileAt, { certKeyChain: [...entries, next] });
          }
          await save();
        },
        async remove(old) {
          const { cert, key, chain } = old as Ref;
          await orNone(api("DELETE", fileAt("cert", cert)));
          await orNone(api("DELETE", fileAt("key", key)));
          if (chain) await orNone(api("DELETE", fileAt("cert", chain)));
          await save();
        },
      }),
    };
  },
  choices: {
    profile: async ({ api }, { side = "client", partition = "Common" }) => {
      type Profile = { name: string; fullPath: string };
      const { items = [] } = await api<{ items?: Profile[] }>(
        "GET",
        `/mgmt/tm/ltm/profile/${list[side]}?$select=name,fullPath&$filter=partition+eq+${partition}`,
      );
      return items.map(({ fullPath }) => ({ value: fullPath, label: fullPath }));
    },
  },
});
