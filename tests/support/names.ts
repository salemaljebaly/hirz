import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { $ } from "bun";
import { scratch } from "./scratch";

/** A real name server (BIND) for `shop.internal`, on this machine only. Anybody may change its records, the way a client that proves over DNS does. */
export async function nameServer(records: Record<string, string>) {
  const folder = scratch("hirz-names");
  mkdirSync(join(folder, "zones"), { mode: 0o777 });
  const port = 20_000 + Math.floor(Math.random() * 20_000);
  writeFileSync(
    join(folder, "named.conf"),
    `options { directory "/var/cache/bind"; listen-on port ${port} { 127.0.0.1; }; listen-on-v6 { none; }; recursion no; dnssec-validation no; };
controls { };
zone "shop.internal" { type primary; file "/zones/shop.internal"; allow-update { any; }; };
`,
  );
  const lines = Object.entries(records).map(([name, address]) => `${name} A ${address}`);
  writeFileSync(
    join(folder, "zones/shop.internal"),
    `$TTL 1\n@ SOA ns.shop.internal. ops.shop.internal. 1 60 60 3600 1\n@ NS ns.shop.internal.\nns A 127.0.0.1\n${lines.join("\n")}\n`,
    { mode: 0o666 },
  );
  await $`chmod -R a+rwX ${folder}`;
  const id = (
    await $`docker run -d --network host -v ${folder}/named.conf:/etc/bind/named.conf:ro -v ${folder}/zones:/zones internetsystemsconsortium/bind9:9.20`
      .quiet()
      .text()
  ).trim();
  return { address: `127.0.0.1:${port}`, port, stop: () => $`docker rm -fv ${id}`.quiet().nothrow() };
}
