import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { $ } from "bun";
import { scratch } from "./scratch";

/** A time server as authorities run them (RFC 3161), made of OpenSSL alone: it signs when it saw a hash. */
export async function timeServer() {
  const folder = scratch("hirz-time");
  const file = (name: string) => join(folder, name);
  writeFileSync(
    file("time.cnf"),
    `[tsa]
default_tsa = one
[one]
serial = ${file("serial")}
crypto_device = builtin
signer_digest = sha256
default_policy = 1.2.3.4.1
digests = sha256, sha384, sha512
accuracy = secs:1
ordering = yes
tsa_name = no
ess_cert_id_alg = sha256
[time]
basicConstraints = critical, CA:FALSE
keyUsage = critical, digitalSignature
extendedKeyUsage = critical, timeStamping
`,
  );
  writeFileSync(file("serial"), "01\n");
  await $`openssl req -x509 -newkey rsa:3072 -nodes -keyout root.key -out root.pem -subj /CN=Time -days 800`
    .cwd(folder)
    .quiet();
  await $`openssl req -newkey rsa:3072 -nodes -keyout own.key -out own.csr -subj /CN=Clock`.cwd(folder).quiet();
  await $`openssl x509 -req -in own.csr -CA root.pem -CAkey root.key -days 700 -extfile time.cnf -extensions time -out own.pem`
    .cwd(folder)
    .quiet();
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const name = crypto.randomUUID();
      await Bun.write(file(`${name}.tsq`), await request.arrayBuffer());
      await $`openssl ts -reply -config time.cnf -queryfile ${name}.tsq -signer own.pem -inkey own.key -chain root.pem -out ${name}.tsr`
        .cwd(folder)
        .quiet();
      return new Response(Bun.file(file(`${name}.tsr`)), {
        headers: { "content-type": "application/timestamp-reply" },
      });
    },
  });
  return {
    url: `http://localhost:${server.port}`,
    root: readFileSync(file("root.pem"), "utf8"),
    stop: () => server.stop(true),
  };
}
