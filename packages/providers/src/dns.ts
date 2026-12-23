import type { dnsConnections } from "@hirz/contracts";
import { xmlField } from "./aws";
import { orNone, ProviderError, part } from "./http";
import type { AwsService } from "./services/aws";
import type { Azure } from "./services/azure";
import type { cloudflareConnection } from "./services/cloudflare";
import type { digitalOceanConnection } from "./services/digital-ocean";
import type { Google } from "./services/google-cloud";
import { pages, type Service } from "./sync";

export type DnsKind = (typeof dnsConnections)[number];
/** All values that one name has to have. Others that are there already stay. */
export type DnsEntry = { name: string; type: "TXT" | "CNAME"; values: string[] };
/** The place where the records of our names are kept. */
export type DnsZones = {
  /** Doing it twice does no harm. */
  put(entry: DnsEntry): Promise<unknown>;
  /** Takes our values away, and nothing else. That they are not there is a good end. */
  remove(entry: DnsEntry): Promise<unknown>;
};
const ttl = 60;
/** Every zone that a name could be in, the nearest one first. */
const suffixes = (name: string) => {
  const parts = name.split(".");
  return parts.slice(0, -1).map((_, i) => parts.slice(i).join("."));
};
/** Asks for each possible zone, and remembers what it found. */
function nearest<Z>(title: string, get: (zone: string) => Promise<Z | undefined>) {
  const known = new Map<string, Promise<Z | undefined>>();
  return async (name: string) => {
    for (const zone of suffixes(name)) {
      if (!known.has(zone)) known.set(zone, get(zone));
      const found = await known.get(zone);
      if (found) return { zone, found, short: name === zone ? "" : name.slice(0, -zone.length - 1) };
    }
    throw new ProviderError(title, 404, "no_zone", `${title} has no zone for ${name}.`);
  };
}
const quoted = (value: string) => `"${value}"`;
const dotted = (value: string) => `${value}.`;
const plain = (value: string) => value.replace(/^"|"$/g, "").replace(/" "/g, "").replace(/\.$/, "");
/** What stands there after ours came or went. A name has one CNAME at most. */
const merged = (there: string[], { type, values }: DnsEntry) =>
  type === "CNAME" ? values : [...new Set([...there.map(plain), ...values])];
const without = (there: string[], { values }: DnsEntry) => there.map(plain).filter((one) => !values.includes(one));
const isFull = (there: string[], { values }: DnsEntry) => values.every((one) => there.map(plain).includes(one));

type Cloudflare = ReturnType<typeof cloudflareConnection>;
function cloudflareZones({ zones: api }: Cloudflare): DnsZones {
  const at = nearest("Cloudflare", async (name) => {
    const { result } = await api("GET", `/zones?name=${part(name)}`);
    return result[0]?.id as string | undefined;
  });
  type Found = { id: string; content: string };
  const find = async ({ name, type }: DnsEntry) => {
    const { found: zone } = await at(name);
    const base = `/zones/${zone}/dns_records`;
    const { result } = await api<{ result: Found[] }>("GET", `${base}?type=${type}&name=${part(name)}&per_page=100`);
    return { base, there: result };
  };
  return {
    async put(entry) {
      const { base, there } = await find(entry);
      const { name, type, values } = entry;
      for (const value of values) {
        if (
          isFull(
            there.map(({ content }) => content),
            { ...entry, values: [value] },
          )
        )
          continue;
        const body = { name, type, ttl, content: type === "TXT" ? quoted(value) : value, proxied: false };
        const [old] = type === "CNAME" ? there : [];
        await api(old ? "PUT" : "POST", old ? `${base}/${old.id}` : base, body);
      }
    },
    async remove(entry) {
      const { base, there } = await find(entry);
      for (const { id, content } of there)
        if (entry.values.includes(plain(content))) await orNone(api("DELETE", `${base}/${id}`));
    },
  };
}

function route53Zones(service: AwsService): DnsZones {
  const api = service.service("route53");
  const version = "/2013-04-01";
  const at = nearest("AWS", async (name) => {
    const text = await api.xml("GET", `${version}/hostedzonesbyname?dnsname=${part(name)}&maxitems=20`);
    // Those that come after it in the alphabet are in the answer as well, and those that only a private network sees.
    const zone = (text.match(/<HostedZone>.*?<\/HostedZone>/gs) ?? []).find(
      (one) => xmlField(one, "Name") === dotted(name) && xmlField(one, "PrivateZone") !== "true",
    );
    return zone && xmlField(zone, "Id")!.split("/").at(-1);
  });
  const find = async ({ name, type }: DnsEntry) => {
    const { found: zone } = await at(name);
    const base = `${version}/hostedzone/${zone}/rrset`;
    const text = await api.xml("GET", `${base}?name=${part(name)}&type=${type}&maxitems=1`);
    const [set = ""] = text.match(/<ResourceRecordSet>.*?<\/ResourceRecordSet>/s) ?? [];
    const ours = xmlField(set, "Name") === dotted(name) && xmlField(set, "Type") === type;
    const there = ours
      ? [...set.matchAll(/<Value>([^<]*)<\/Value>/g)].map(([, value]) => plain(unescaped(value!)))
      : [];
    return { base, there, ttl: Number(xmlField(set, "TTL") ?? ttl) };
  };
  const unescaped = (text: string) => text.replaceAll("&quot;", '"').replaceAll("&amp;", "&");
  const change = (base: string, action: string, { name, type }: DnsEntry, values: string[], seconds = ttl) => {
    const records = values
      .map((value) => `<ResourceRecord><Value>${type === "TXT" ? quoted(value) : value}</Value></ResourceRecord>`)
      .join("");
    const set = `<Name>${name}</Name><Type>${type}</Type><TTL>${seconds}</TTL><ResourceRecords>${records}</ResourceRecords>`;
    const body = `<?xml version="1.0" encoding="UTF-8"?><ChangeResourceRecordSetsRequest xmlns="https://route53.amazonaws.com/doc/2013-04-01/"><ChangeBatch><Changes><Change><Action>${action}</Action><ResourceRecordSet>${set}</ResourceRecordSet></Change></Changes></ChangeBatch></ChangeResourceRecordSetsRequest>`;
    return api.xml("POST", base, body);
  };
  return {
    async put(entry) {
      const { base, there } = await find(entry);
      if (!isFull(there, entry)) await change(base, "UPSERT", entry, merged(there, entry));
    },
    async remove(entry) {
      const { base, there, ttl: seconds } = await find(entry);
      const left = without(there, entry);
      if (left.length === there.length) return;
      // A record is deleted only by whoever says exactly what stands in it.
      if (left.length) await change(base, "UPSERT", entry, left, seconds);
      else await change(base, "DELETE", entry, there, seconds);
    },
  };
}

function googleZones(google: Google): DnsZones {
  const api = google.service("https://dns.googleapis.com/dns/v1");
  const base = `/projects/${part(google.project)}/managedZones`;
  const at = nearest("Google Cloud", async (name) => {
    const { managedZones = [] } = await api("GET", `${base}?dnsName=${part(dotted(name))}`);
    return managedZones.find(({ visibility }: { visibility?: string }) => visibility !== "private")?.name as
      | string
      | undefined;
  });
  const find = async ({ name, type }: DnsEntry) => {
    const { found: zone } = await at(name);
    const sets = `${base}/${zone}/rrsets`;
    const one = `${sets}/${part(dotted(name))}/${type}`;
    const there = (await orNone(api<{ rrdatas: string[] }>("GET", one)))?.rrdatas;
    return { sets, one, there };
  };
  const body = ({ name, type }: DnsEntry, values: string[]) => ({
    ...{ name: dotted(name), type, ttl },
    rrdatas: values.map(type === "TXT" ? quoted : dotted),
  });
  return {
    async put(entry) {
      const { sets, one, there = [] } = await find(entry);
      if (isFull(there, entry)) return;
      await api(there.length ? "PATCH" : "POST", there.length ? one : sets, body(entry, merged(there, entry)));
    },
    async remove(entry) {
      const { one, there = [] } = await find(entry);
      const left = without(there, entry);
      if (left.length === there.length) return;
      if (left.length) await api("PATCH", one, body(entry, left));
      else await orNone(api("DELETE", one));
    },
  };
}

function azureZones(azure: Azure): DnsZones {
  const api = azure.service("https://management.azure.com", "https://management.azure.com");
  const version = "api-version=2018-05-01";
  let known: Promise<Map<string, string>> | undefined;
  const all = async () => {
    const { value: subscriptions } = await api("GET", "/subscriptions?api-version=2022-12-01");
    const zones = new Map<string, string>();
    for (const { subscriptionId } of subscriptions) {
      type Zone = { id: string; name: string };
      const first = `/subscriptions/${subscriptionId}/providers/Microsoft.Network/dnszones?${version}`;
      const found = await pages<Zone, string>(async (next = first) => {
        const answer = await api("GET", next);
        return { items: answer.value, next: answer.nextLink };
      });
      for (const { id, name } of found) zones.set(name.toLowerCase(), id);
    }
    return zones;
  };
  const at = nearest("Azure", async (name) => {
    known ??= all();
    return (await known).get(name);
  });
  type Properties = { TTL?: number; TXTRecords?: { value: string[] }[]; CNAMERecord?: { cname: string } };
  const find = async ({ name, type }: DnsEntry) => {
    const { found, short } = await at(name);
    const one = `${found}/${type}/${short || "@"}?${version}`;
    const set = (await orNone(api<{ etag: string; properties: Properties }>("GET", one))) ?? undefined;
    const { TXTRecords = [], CNAMERecord } = set?.properties ?? {};
    const there =
      type === "TXT" ? TXTRecords.map(({ value }) => value.join("")) : CNAMERecord ? [CNAMERecord.cname] : [];
    // Nobody else changes it between reading and writing.
    const only: Record<string, string> = set ? { "if-match": set.etag } : { "if-none-match": "*" };
    return { one, there, headers: only };
  };
  const body = ({ type }: DnsEntry, values: string[]) => ({
    properties: {
      TTL: ttl,
      ...(type === "TXT"
        ? { TXTRecords: values.map((one) => ({ value: [one] })) }
        : { CNAMERecord: { cname: values[0] } }),
    },
  });
  return {
    async put(entry) {
      const { one, there, headers } = await find(entry);
      if (!isFull(there, entry)) await api("PUT", one, body(entry, merged(there, entry)), { headers });
    },
    async remove(entry) {
      const { one, there, headers } = await find(entry);
      const left = without(there, entry);
      if (left.length === there.length) return;
      if (left.length) await api("PUT", one, body(entry, left), { headers });
      else await api("DELETE", one, undefined, { headers });
    },
  };
}

type DigitalOcean = ReturnType<typeof digitalOceanConnection>;
function digitalOceanZones({ api }: DigitalOcean): DnsZones {
  const at = nearest("DigitalOcean", async (name) => (await orNone(api("GET", `/domains/${part(name)}`)))?.domain);
  type Found = { id: number; data: string };
  const find = async ({ name, type }: DnsEntry) => {
    const { zone, short } = await at(name);
    const base = `/domains/${part(zone)}/records`;
    const { domain_records = [] } = await api<{ domain_records?: Found[] }>(
      "GET",
      `${base}?type=${type}&name=${part(name)}&per_page=200`,
    );
    return { base, there: domain_records, short: short || "@" };
  };
  return {
    async put(entry) {
      const { base, there, short } = await find(entry);
      const { type, values } = entry;
      for (const value of values) {
        if (there.some(({ data }) => plain(data) === value)) continue;
        const body = { type, name: short, data: type === "TXT" ? value : dotted(value), ttl };
        const [old] = type === "CNAME" ? there : [];
        await api(old ? "PUT" : "POST", old ? `${base}/${old.id}` : base, body);
      }
    },
    async remove(entry) {
      const { base, there } = await find(entry);
      for (const { id, data } of there)
        if (entry.values.includes(plain(data))) await orNone(api("DELETE", `${base}/${id}`));
    },
  };
}

const zones: { [K in DnsKind]: (service: any) => DnsZones } = {
  cloudflare: cloudflareZones,
  aws: route53Zones,
  "google-cloud": googleZones,
  azure: azureZones,
  "digital-ocean": digitalOceanZones,
};
export const dnsZones = (kind: DnsKind, service: Service): DnsZones => zones[kind](service);
