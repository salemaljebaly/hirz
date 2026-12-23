import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { aws } from "@hirz/providers";
import { $ } from "bun";
import { cloudStory } from "../support/cloud-story";
import { runGuide } from "../support/guide";
import { internet } from "../support/linux-server";
import { scratch } from "../support/scratch";

/**
 * The button of AWS, on a stand-in for AWS. A live account is still needed to
 * see that the console takes the template and that the real services agree.
 */
const file = join(import.meta.dir, "../../deploy/aws/hirz.yaml");
const template = readFileSync(file, "utf8");
let net: Awaited<ReturnType<typeof internet>>;
beforeAll(async () => {
  net = await internet("198.51.100");
  await net.publish("0.1.0");
}, 400_000);
afterAll(() => net?.stop(), 120_000);

test("the template is right by the published descriptions of every service in it", async () => {
  const done = await $`uvx cfn-lint -i I -- ${file}`.quiet().nothrow();
  expect(done.stdout.toString()).toBe("");
  expect(done.exitCode).toBe(0);
}, 120_000);

test("only the bucket and the key for it outlive the stack", () => {
  const { Resources } = Bun.YAML.parse(template.replace(/!(\w+)/g, "")) as {
    Resources: Record<string, { DeletionPolicy?: string }>;
  };
  const kept = Object.entries(Resources).filter(([, one]) => one.DeletionPolicy === "Retain");
  expect(kept.map(([name]) => name)).toEqual(["Backups"]);
});

test("the stack ends in a sign-in page, and a new one goes on from the bucket that the first one left", async () => {
  const region = "eu-west-1";
  let [bucket, stacks] = ["", 0];
  const keys = async () => ({ accessKeyId: "test", secretAccessKey: "test" });
  const service = (name: string) => aws({ keys, region, service: name, endpoint: net.storage });
  const cloud = (action: string, fields: Record<string, string>) =>
    service("cloudformation").form(action, "2010-05-15", { StackName: `hirz-${stacks}`, ...fields });
  const one = (xml: string, name: string) => new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml)?.[1] ?? "";

  // The stand-in does not wait for the machine and does not look for the image. The signal of the machine is caught here.
  const signals: { Status: string; Data: string }[] = [];
  const handle = Bun.serve({
    hostname: `${net.range}.1`,
    port: 0,
    async fetch(request) {
      signals.push(await request.json());
      return new Response();
    },
  });
  const without = (text: string, from: string, to: string) =>
    text.slice(0, text.indexOf(from)) + text.slice(text.indexOf(to, text.indexOf(from)));
  let known = without(template, "  Handle:\n", "Outputs:\n");
  known = without(known, "  Open:\n", "  Address:\n    Description")
    .replace("'${Handle}'", handle.url.href)
    .replace("      LaunchTemplate: {", "      ImageId: ami-1234abcd\n      LaunchTemplate: {");
  expect(known).not.toContain("Ready");

  const script = async (address: string) => {
    // A second one beside the first, because the stand-in does not know in which order AWS takes a stack apart.
    stacks++;
    const parameters = {
      "Parameters.member.1.ParameterKey": "ContinueFrom",
      "Parameters.member.1.ParameterValue": bucket,
    };
    await cloud("CreateStack", { TemplateBody: known, "Capabilities.member.1": "CAPABILITY_IAM", ...parameters });
    const made = await cloud("DescribeStackResources", {});
    const server = /<LogicalResourceId>Server<[\s\S]*?<PhysicalResourceId>([^<]+)/.exec(made)![1]!;
    const stack = await cloud("DescribeStacks", {});
    const output = (name: string) => new RegExp(`<OutputKey>${name}</OutputKey><OutputValue>([^<]*)`).exec(stack)![1]!;
    if (bucket) expect(output("Backups")).toBe(bucket);
    bucket = output("Backups");
    const data = await service("ec2").form("DescribeInstanceAttribute", "2016-11-15", {
      InstanceId: server,
      Attribute: "userData",
    });
    const text = Buffer.from(one(data, "value"), "base64").toString();
    expect(text).toContain(`--address '${output("Address")}'`);
    return text.replace(output("Address"), address);
  };
  await cloudStory(net, {
    script,
    clouds: { AWS_ENDPOINT_URL: net.storage, AWS_EC2_METADATA_SERVICE_ENDPOINT: net.storage },
    link: () => {
      expect(signals.map((signal) => signal.Status)).toEqual(["SUCCESS"]);
      return signals[0]!.Data;
    },
    rootKey: async () => {
      type Answer = { Parameter: { Value: string; Type: string } };
      const Name = `/hirz/${bucket}/root-key`;
      const kept = await service("ssm").json<Answer>("AmazonSSM.GetParameter", { Name, WithDecryption: true });
      expect(kept.Parameter.Type).toBe("SecureString");
      return kept.Parameter.Value;
    },
    said: "/var/log/hirz.log",
  });

  // The way of the guide, with the command line of AWS itself.
  const folder = scratch("hirz-aws");
  writeFileSync(join(folder, "hirz.yaml"), known);
  const place = await $`uvx --from awscli python -c ${"import sys; print(sys.prefix)"}`.quiet().text();
  const steps = await runGuide("docs/deploy/clouds.md", {
    part: "AWS",
    folder,
    replace: { "deploy/aws/hirz.yaml": "hirz.yaml" },
    env: {
      ...{ AWS_ACCESS_KEY_ID: "test", AWS_SECRET_ACCESS_KEY: "test" },
      // Version 1 of the command line, which is what Python has, only reads the second name.
      ...{ AWS_REGION: region, AWS_DEFAULT_REGION: region },
      ...{ AWS_ENDPOINT_URL: net.storage, NO_PROXY: "*" },
    },
    programs: { aws: `exec ${place.trim()}/bin/aws "$@"` },
  });
  // The stand-in tells no outputs of a stack that came by a change set. They are checked above.
  expect(steps[0]!.said).toContain("Successfully created/updated stack - hirz");
  await handle.stop(true);
}, 500_000);
