/** Runs the acceptance test of one feature: `bun run accept <feature-id>`. */
const id = process.argv[2];
if (!id || !/^[a-z0-9-]+$/.test(id)) {
  console.error("usage: bun run accept <feature-id>");
  process.exit(2);
}
// Every service that secrets are sent to has the same test.
const service = id.startsWith("sync-") && id !== "sync-core" ? id.slice(5) : undefined;
const child = Bun.spawn(["bun", "test", `./tests/accept/${service ? "syncs" : id}.test.ts`], {
  stdio: ["ignore", "inherit", "inherit"],
  ...(service && { env: { ...Bun.env, ONLY: service } }),
});
process.exit(await child.exited);

export {};
