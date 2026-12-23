/**
 * Asks the real App Store Connect what `hirz mobile apple` would do, and changes nothing there:
 *
 *   bun tools/try-apple.ts <.env of fastlane> [bundle id …]
 *
 * The key is read from the file, is kept in a database of its own that is dropped at the end, and is never shown. Every
 * request but GET is refused here, before it leaves this computer. It needs the PostgreSQL of the tests.
 */
import { resolve } from "node:path";
import { type ApplePlan, appleKinds } from "@hirz/contracts";
import type { Fetch } from "@hirz/providers";
import { signedIn } from "../tests/support/cli";
import { owner, testServer } from "../tests/support/server";

const [file, ...apps] = process.argv.slice(2);
if (!file) throw new Error("Name the .env of fastlane that has the key of App Store Connect.");
const asked: string[] = [];
const onlyLook: Fetch = async (input, init) => {
  const request = new Request(input, init);
  const { host, pathname } = new URL(request.url);
  if (request.method !== "GET" || host !== "api.appstoreconnect.apple.com")
    throw new Error(`Not sent: ${request.method} ${host}${pathname}`);
  const answer = await fetch(request);
  asked.push(`${request.method} ${pathname} ${answer.status}`);
  return answer;
};
const server = await testServer({}, { send: onlyLook });
try {
  const cli = await signedIn(server, await owner(server));
  await cli.json(["mobile", "add", resolve(file)]);
  console.log("✓ the key is kept, encrypted");
  for (const kind of appleKinds) {
    const args = ["mobile", "apple", "--kind", kind, ...apps.flatMap((app) => ["--app", app])];
    const { out, problems } = await cli.run([...args, "--json"]);
    if (!out) {
      console.log(`✗ ${kind}: ${problems.trim()}`);
      process.exitCode = 1;
      continue;
    }
    const { account, steps, hints, problems: wrong } = JSON.parse(out) as ApplePlan;
    const count = Object.entries(account).map(([what, all]) => `${all.length} ${what}`);
    console.log(`✓ ${kind}: the team has ${count.join(", ")}`);
    for (const step of steps) console.log(`    would ${step.do} ${step.what} ${step.name} (${step.why})`);
    for (const { code, names } of hints) console.log(`    ${code}: ${names.join(", ")}`);
    for (const { code, name } of wrong) console.log(`    ${code} ${name}`);
  }
} finally {
  await server.stop();
}
console.log(`Sent to Apple, and nothing else:\n  ${[...new Set(asked)].join("\n  ")}`);
process.exit();
