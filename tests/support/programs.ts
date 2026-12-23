import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { $ } from "bun";

const root = join(import.meta.dir, "../..");
const programs = {
  terraform: {
    url: "https://releases.hashicorp.com/terraform/1.17.3/terraform_1.17.3_linux_amd64.zip",
    hash: "c020da3e2b9e6ab1484119034bfe4233aa2b1669fc10e2455edded020ccd0510",
  },
  tofu: {
    url: "https://github.com/opentofu/opentofu/releases/download/v1.13.13/tofu_1.13.13_linux_amd64.zip",
    hash: "fd5382d25a14f19fd03c6190407bd1e940492b81cbf72c00a6d0743a0eba7068",
  },
  act: {
    url: "https://github.com/nektos/act/releases/download/v0.2.99/act_Linux_x86_64.tar.gz",
    hash: "244abf6b011257ae959be907d618a8243863991020190c9107e151b545e32cdd",
  },
  kind: {
    url: "https://github.com/kubernetes-sigs/kind/releases/download/v0.33.0/kind-linux-amd64",
    hash: "aee6151561422756b764a4ae28e7f44cda5af5a9eead3cc9985112b1de8d8e0d",
  },
  cosign: {
    url: "https://github.com/sigstore/cosign/releases/download/v3.1.7/cosign-linux-amd64",
    hash: "51c91de4d1a42872db0067b48518175e8cb08f6c1d53c21bdc8cb1c552f53afe",
  },
  pulumi: {
    url: "https://github.com/pulumi/pulumi/releases/download/v3.282.0/pulumi-v3.282.0-linux-x64.tar.gz",
    hash: "6168fab330f12ffc33db930d171a83f85059d959ad20c9931a4d14755c4f3f3b",
  },
  zlint: {
    url: "https://github.com/zmap/zlint/releases/download/v3.7.4/zlint_3.7.4_Linux_x86_64.tar.gz",
    hash: "7956764b9ae8f1d87fbc2f02b7c5ccaf6e56a56afa07eca27bd5cca9dc9f7ce4",
  },
};
/** Some archives have a folder of their own. */
const folders: Partial<Record<keyof typeof programs, string>> = {
  pulumi: "pulumi",
  zlint: "zlint_3.7.4_Linux_x86_64",
};
/** The real program, downloaded once and checked. Gives the folder that it is in. */
export async function program(name: keyof typeof programs) {
  const { url, hash } = programs[name];
  const folder = join(tmpdir(), `hirz-programs-${hash.slice(0, 12)}`);
  const inside = join(folder, folders[name] ?? "");
  if (existsSync(join(inside, name))) return inside;
  const archive = Buffer.from(await (await fetch(url)).arrayBuffer());
  const found = createHash("sha256").update(archive).digest("hex");
  if (found !== hash) throw new Error(`This is another ${name}: ${found}`);
  mkdirSync(folder, { recursive: true });
  const packed = /\.(zip|gz)$/.test(url);
  const file = join(folder, packed ? url.split("/").at(-1)! : name);
  writeFileSync(file, archive);
  if (packed) await (file.endsWith(".zip") ? $`unzip -qo ${file} -d ${folder}` : $`tar xzf ${file} -C ${folder}`);
  chmodSync(join(inside, name), 0o755);
  return inside;
}
/** Our provider for Terraform, built the way a release is. Gives the folder that it is in. */
export async function terraformProvider() {
  const folder = join(tmpdir(), "hirz-terraform-provider");
  await $`go build -buildvcs=false -trimpath -o ${join(folder, "terraform-provider-hirz")} .`
    .cwd(join(root, "terraform"))
    .quiet();
  return folder;
}
/** The controller of cert-manager, which has its images in a registry of its own. Built once from the source that Go keeps. */
export async function certManager() {
  const version = "v1.22.0";
  const folder = join(tmpdir(), `hirz-cert-manager-${version}`);
  const binary = join(folder, "controller");
  if (existsSync(binary)) return { binary, crds: join(folder, "tree/deploy/crds") };
  // Its program is a module of its own, and is named by the commit of the same release.
  const of = "github.com/cert-manager/cert-manager";
  const main = "v0.0.0-20261217100618-33474b711d73";
  mkdirSync(folder, { recursive: true });
  const fetched = async (module: string, at: string, to: string) => {
    await Bun.write(join(folder, "source.zip"), await fetch(`https://proxy.golang.org/${module}/@v/${at}.zip`));
    await $`rm -rf out && unzip -q source.zip -d out && mkdir -p ${dirname(to)} && mv out/${module}@${at} ${to} && rm -rf out source.zip`
      .cwd(folder)
      .quiet();
  };
  await $`rm -rf tree`.cwd(folder).quiet();
  await fetched(of, version, "tree");
  await fetched(`${of}/cmd/controller`, main, "tree/cmd/controller");
  await $`go build -buildvcs=false -trimpath -o ${binary} .`.cwd(join(folder, "tree/cmd/controller")).quiet();
  return { binary, crds: join(folder, "tree/deploy/crds") };
}
const goPrograms = {
  estclient: "github.com/globalsign/est/cmd/estclient@v1.0.7",
};
/** A program that its authors publish as source only. Go checks what it fetches against its public log. */
export async function goProgram(name: keyof typeof goPrograms) {
  const folder = join(tmpdir(), `hirz-programs-${goPrograms[name].split("@")[1]}`);
  if (!existsSync(join(folder, name)))
    await $`go install ${goPrograms[name]}`.env({ ...process.env, GOBIN: folder }).quiet();
  return join(folder, name);
}
async function systemImage(name: string) {
  const { NODE_EXTRA_CA_CERTS: ca } = process.env;
  const more = ca ? ["--secret", `id=ca,src=${ca}`] : [];
  const tag = `hirz/${name}:test`;
  await $`docker build -q --network host --build-arg HTTPS_PROXY ${more} -t ${tag} tests/support/${name}`
    .cwd(root)
    .quiet();
  return tag;
}
/** Programs that a Linux system brings: strongSwan, certmonger, and what lets it speak to Windows servers. */
export const clientsImage = () => systemImage("clients");
/** Programs that sign software: jarsigner, osslsigncode, GnuPG, rpm, and Wine for the module of Windows. */
export const signersImage = () => systemImage("signers");
/** Machines of an office: a domain of Windows, a server with SSH and a desktop. */
export const officeImage = () => systemImage("office");
