import { expect, test } from "bun:test";
import { contract } from "@hirz/contracts";
import { deliveryBench, print } from "../support/deliveries";
import { runGuide } from "../support/guide";
import { type PlaceStand, placeStands } from "../support/services/places";

const { certificateDeliveries: deliveries } = contract;
const all = deliveryBench();
const { story } = all;
test("linux-server: the new certificate is in place and served before the old one is removed", async () => {
  let stand!: PlaceStand;
  const made = await story("linux-server", async () => {
    stand = await placeStands["linux-server"]();
    return stand;
  });
  const { bench, at, printOf, renew, run } = all;
  const { boss } = bench;
  const certificate = made.certificate.id;
  const change = (settings: object) =>
    boss.call(deliveries.update, {
      ...at,
      ...{ delivery: made.id, body: { settings: { ...made.settings, ...settings }, replace: true } },
    });

  // A program that does not take the new one gets the old one back, and people read what it said.
  const before = print(await stand.served());
  await renew(certificate);
  await change({ after: "echo 'the port is wrong' >&2; exit 3" });
  let shown = await run(made.id, stand);
  expect(shown.state).toBe("stuck");
  expect(shown.problem).toContain("the port is wrong");
  expect(shown.problem).toContain("the old files are back");
  await change({ after: "pkill -HUP -o nginx; false" });
  shown = await run(made.id, stand);
  expect(shown.state).toBe("stuck");
  await Bun.sleep(300);
  expect(print(await stand.served())).toBe(before);

  // When the first command fails, nothing is written.
  await change({ before: "echo 'not now' && false" });
  shown = await run(made.id, stand);
  expect(shown.problem).toContain("so nothing was written. not now");
  await change({});
  shown = await run(made.id, stand);
  expect(shown).toMatchObject({ state: "there", problem: null, version: 3 });
  expect(print(await stand.served())).toBe(await printOf(certificate));

  // The other ways to lay it down, each readable by the tools that want it so.
  const read = (path: string) => stand.shell!(`cat ${path}`);
  await change({ files: "one", name: "haproxy", after: "true" });
  shown = await run(made.id, stand);
  expect(shown.state).toBe("there");
  const pem = await read("/tls/haproxy.pem");
  expect(pem.match(/-----BEGIN [A-Z ]+-----/g)).toHaveLength(3);
  expect(pem).toMatch(/PRIVATE KEY-----\s*$/);
  await change({ files: "pfx", name: "java", password: "store-password", after: "true" });
  shown = await run(made.id, stand);
  expect(shown).toMatchObject({ state: "there", hasSecret: true });
  expect(JSON.stringify(shown)).not.toContain("store-password");
  const listed = await stand.shell!(
    "sudo -u nobody cat /tls/java.pfx >/dev/null 2>&1 && echo open; base64 /tls/java.pfx | tr -d '\\n'",
  );
  expect(listed).not.toContain("open");
  const pfx = `/tmp/hirz-${made.id}.pfx`;
  await Bun.write(pfx, new Uint8Array(Buffer.from(listed, "base64")));
  const { $ } = Bun;
  const shows = await $`openssl pkcs12 -in ${pfx} -nokeys -clcerts -passin pass:store-password`.quiet().text();
  await $`rm ${pfx}`;
  expect(print(/-----BEGIN[\s\S]+?-----END CERTIFICATE-----/.exec(shows)![0])).toBe(await printOf(certificate));
  // It is still the same one the next time, although nobody can look into it.
  shown = await run(made.id, stand);
  expect(shown).toMatchObject({ state: "there", version: 3 });

  // The commands of the page do the same as the form.
  await boss.call(deliveries.delete, { ...at, delivery: made.id });
  const { token } = await boss.call(contract.tokens.create, { body: { name: "Laptop", days: 1 } });
  const steps = await runGuide("docs/certificate-places.md", {
    env: { HIRZ_URL: bench.server.url, HIRZ_TOKEN: token, HIRZ_PROJECT: bench.project },
    part: "",
    replace: {
      CERTIFICATE: certificate,
      ...{ CONNECTION: made.connection, "address=shop.example.com:443": `address=${stand.address}` },
      "/etc/nginx/tls": "/tls",
      '"sudo":true': '"sudo":true,"name":"web"',
      "systemctl reload nginx": "pkill -HUP -o nginx",
      "certificateDeliveries.create": "certificateDeliveries.create replace=true",
    },
  });
  const said = steps.map((step) => step.said).join("\n");
  expect(said).toContain(made.connection);
  expect(said).toContain(certificate);
  const [again] = (await boss.call(deliveries.list, { ...at, query: {} })).items;
  shown = await run(again!.id, stand);
  expect(shown).toMatchObject({ state: "there", address: stand.address });
}, 110_000);
