import { contract } from "@hirz/contracts";
import { files } from "../../tools/release";
import { clusterWithNode, ownImage } from "./emulators";
import { runGuide } from "./guide";
import { scratch } from "./scratch";
import { owner, type TestServer, testServer } from "./server";

/** A cluster with our operator in it, and a server that its service account `shop/app` may sign in to. */
export async function operated(values: string[] = [], clusterArguments: string[] = []) {
  const server = await testServer({ HIRZ_ALLOW_PRIVATE_TARGETS: "true" });
  const [boss, images] = await Promise.all([owner(server), Promise.all([ownImage("cli"), ownImage("operator")])]);
  const cluster = await clusterWithNode(images, clusterArguments);
  try {
    return await install(server, boss, cluster, images, values);
  } catch (error) {
    await Promise.all([cluster.stop(), server.stop()]);
    throw error;
  }
}
async function install(
  server: TestServer,
  boss: Awaited<ReturnType<typeof owner>>,
  cluster: Awaited<ReturnType<typeof clusterWithNode>>,
  images: string[],
  values: string[],
) {
  const url = `http://${cluster.outside}:${new URL(server.url).port}`;
  const [cli, operator] = images as [string, string];
  const project = await boss.call(contract.projects.create, { body: { name: "Shop" } });
  const machine = await boss.call(contract.machines.create, { body: { name: "cluster" } });
  await boss.call(contract.machines.setMethod, {
    machine: machine.id,
    kind: "kubernetes",
    body: { settings: { host: cluster.host, ca: cluster.ca, namespaces: ["shop"], names: ["app"] } },
  });
  await boss.call(contract.projects.grant, {
    project: project.slug,
    body: { principal: { kind: "machine", id: machine.id }, role: "developer" },
  });
  await cluster.kubectl("create", "namespace", "shop");
  await cluster.kubectl("create", "serviceaccount", "app", "-n", "shop");
  // Lets a token be reviewed with nothing but itself.
  const delegator = ["--clusterrole=system:auth-delegator", "--serviceaccount=shop:app"];
  await cluster.kubectl("create", "clusterrolebinding", "app-reviews", ...delegator);
  const [image, tag] = operator.split(":");
  const settings = [
    "allowHttp=true",
    `image.repository=${image}`,
    `image.tag=${tag}`,
    `injector.image.tag=${cli.split(":")[1]}`,
  ];
  // The command of the guide, with our images and the address of this server.
  const more = [...settings, "every=8", ...values].map((one) => ` --set ${one}`).join("");
  const release = scratch("hirz-release");
  await files(release);
  await runGuide("docs/kubernetes.md", {
    replace: {
      "https://github.com/salemaljebaly/hirz/releases/latest/download": release,
      "url=https://hirz.example.com": `url=${url}${more}`,
    },
    programs: { helm: await cluster.helm() },
  });
  await cluster.kubectl("rollout", "status", "deployment/hirz-operator", "-n", "hirz", "--timeout=90s");
  await cluster.kubectl("config", "set-context", "--current", "--namespace=shop");
  const set = (secrets: Record<string, string>) =>
    boss.call(contract.secrets.write, {
      project: project.slug,
      body: { environment: "dev", secrets: Object.entries(secrets).map(([name, value]) => ({ name, value })) },
    });
  return {
    server,
    boss,
    cluster,
    project,
    machine,
    image: cli,
    set,
    place: { project: project.slug, environment: "dev", signIn: { machine: machine.id, serviceAccount: "app" } },
    json: async (...what: string[]) => JSON.parse(await cluster.kubectl("get", ...what, "-o", "json")),
    async stop() {
      await cluster.stop();
      await server.stop();
    },
  };
}
