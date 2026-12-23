import { afterAll, beforeAll, expect, test } from "bun:test";
import { join } from "node:path";
import { $ } from "bun";
import { cloudStory } from "../support/cloud-story";
import { googleCloud } from "../support/google-cloud";
import { runGuide } from "../support/guide";
import { internet } from "../support/linux-server";

/**
 * The script behind the button of Google Cloud: the real `gcloud`, on a
 * stand-in for Google Cloud. A live account is still needed to see that the
 * real services agree.
 */
const script = join(import.meta.dir, "../../deploy/google-cloud/hirz.sh");
let net: Awaited<ReturnType<typeof internet>>;
let cloud: ReturnType<typeof googleCloud>;
let address = "";
beforeAll(async () => {
  net = await internet("198.18.7");
  await net.publish("0.1.0");
  await net.run("google", "198.18.7.7", [], "fsouza/fake-gcs-server:latest", ["-scheme", "http", "-port", "80"]);
  cloud = googleCloud(() => address, net.here);
  await cloud.ready();
}, 400_000);
afterAll(async () => {
  await cloud?.stop();
  await net?.stop();
}, 120_000);
// One try: here the machine starts only after the script has asked for it.
const hirz = (what: string) =>
  $`sh ${script} ${what}`
    .env({ ...cloud.env, HIRZ_TRIES: "1" })
    .quiet()
    .nothrow();
const made = (part: string) => [...cloud.there].filter(([path]) => path.includes(part) && !path.includes("#"));

test("one command ends in a sign-in page, a removal leaves the backups, and the next one goes on from them", async () => {
  const storage = "http://198.18.7.7";
  let links = "";
  await cloudStory(net, {
    async script(at) {
      address = at;
      await hirz("up");
      const [, machine] = made("/instances/")[0]!;
      expect(machine.networkInterfaces[0].accessConfigs[0].natIP).toBe(at);
      expect(machine.serviceAccounts[0].email).toBe("hirz@demo-project.iam.gserviceaccount.com");
      const [, bucket] = made("/b/")[0]!;
      expect(bucket.iamConfiguration.publicAccessPrevention).toBe("enforced");
      await fetch(`${storage}/storage/v1/b?project=p`, {
        method: "POST",
        body: JSON.stringify({ name: "hirz-backups-demo-project" }),
      });
      const text: string = machine.metadata.items.find((item: { key: string }) => item.key === "startup-script").value;
      links = /HIRZ_SETUP_CODE=(\w+)/.exec(text)![1]!;
      return text;
    },
    clouds: {
      GOOGLE_STORAGE_URL: storage,
      GOOGLE_SECRET_MANAGER_URL: cloud.url,
      GCE_METADATA_HOST: new URL(cloud.url).host,
    },
    link: (said) => {
      const link = /https:\/\/\S+#setup=\w+/.exec(said)![0];
      expect(link).toEndWith(links);
      return link;
    },
    rootKey: async () => {
      const kept = cloud.there.get("/projects/demo-project/secrets/hirz-root-key#text")!;
      return Buffer.from(kept.payload.data, "base64").toString();
    },
    async remove() {
      const said = await hirz("remove");
      expect(said.exitCode).toBe(0);
      expect(said.stdout.toString()).toContain("gs://hirz-backups-demo-project");
      const left = made("").map(([path]) => path);
      expect(left.sort()).toEqual(["/b/hirz-backups-demo-project", "/projects/demo-project/secrets/hirz-root-key"]);
    },
  });
}, 600_000);

test("it can be run again, and makes nothing twice", async () => {
  const before = cloud.calls.length;
  const again = await hirz("up");
  expect(again.stdout.toString()).toContain("The server is there already");
  const writes = cloud.calls.slice(before).filter((call) => /^(POST|DELETE)/.test(call));
  expect(writes.filter((call) => !/IamPolicy|services/.test(call))).toEqual([]);
  const steps = await runGuide("docs/deploy/clouds.md", {
    part: "Google Cloud",
    replace: { "deploy/google-cloud/hirz.sh": script },
    env: { ...(cloud.env as Record<string, string>), HIRZ_TRIES: "1" },
  });
  expect(steps[1]!.said).toContain("gs://hirz-backups-demo-project");
}, 120_000);
