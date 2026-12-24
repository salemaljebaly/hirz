/** Everything the page points at. When the documentation has an address of its own, change `docs` here. */
export const repository = "https://github.com/salemaljebaly/hirz";
const docs = `${repository}/blob/main/docs`;

export const links = {
  repository,
  docs: `${docs}/README.md`,
  agents: `${docs}/agents.md`,
  containers: `${docs}/agents/containers.md`,
  encryption: `${docs}/decisions/encryption.md`,
  review: `${docs}/security-review.md`,
  move: `${docs}/migrate/README.md`,
  laptop: `${docs}/self-hosting.md`,
  server: `${docs}/deploy/server.md`,
  clouds: `${docs}/deploy/clouds.md`,
  kubernetes: `${docs}/deploy/kubernetes.md`,
  syncs: `${docs}/syncs.md`,
  rotations: `${docs}/rotations.md`,
  dynamic: `${docs}/dynamic-secrets.md`,
  certificates: `${docs}/certificates.md`,
  keys: `${docs}/keys.md`,
  leaks: `${docs}/scanning.md`,
  decoys: `${docs}/decoys.md`,
  mobile: `${docs}/mobile.md`,
  licence: `${repository}/blob/main/LICENSE`,
  security: `${repository}/blob/main/SECURITY.md`,
};

export const command = `git clone ${repository}\ncd hirz\ndocker compose up -d --wait`;
