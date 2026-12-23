import { createCipheriv, pbkdf2Sync, randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { $ } from "bun";

/** The way fastlane match locks a file today. */
function locked(password: string, plain: Buffer) {
  const salt = randomBytes(8);
  const made = pbkdf2Sync(password, salt, 10_000, 68, "sha256");
  const cipher = createCipheriv("aes-256-gcm", made.subarray(0, 32), made.subarray(32, 44));
  cipher.setAAD(made.subarray(44));
  const content = Buffer.concat([cipher.update(plain), cipher.final()]);
  const whole = Buffer.concat([Buffer.from("match_encrypted_v2__"), salt, cipher.getAuthTag(), content]);
  return whole.toString("base64").replace(/(.{60})/g, "$1\n");
}

type File = { file: { data: string } };
/** A repository as fastlane match leaves it, on the branch `team`. Gives back its address. */
export async function matchRepository(
  folder: string,
  password: string,
  certificates: Record<string, { pem: string; key: string }>,
  profiles: Record<string, File>,
) {
  const put = (path: string, content: string) => {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), content);
  };
  for (const [id, { pem, key }] of Object.entries(certificates)) {
    const der = Buffer.from(pem.replace(/-----[^-]+-----|\s/g, ""), "base64");
    put(`certs/distribution/${id}.cer`, locked(password, der));
    put(`certs/distribution/${id}.p12`, locked(password, Buffer.from(key)));
  }
  for (const [name, { file }] of Object.entries(profiles))
    put(`profiles/${name}.mobileprovision`, locked(password, Buffer.from(file.data, "base64")));
  put("README.md", "Nothing to see here.");
  await $`git init -q -b team && git add . && git -c user.name=a -c user.email=a@example.com commit -qm first`
    .cwd(folder)
    .env({ PATH: process.env.PATH!, HOME: folder });
  return `file://${folder}`;
}
