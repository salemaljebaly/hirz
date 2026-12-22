/** Runs the acceptance test of one feature: `bun run accept <feature-id>`. */
const id = process.argv[2];
if (!id || !/^[a-z0-9-]+$/.test(id)) {
  console.error("usage: bun run accept <feature-id>");
  process.exit(2);
}
const child = Bun.spawn(["bun", "test", `./tests/accept/${id}.test.ts`], {
  stdio: ["ignore", "inherit", "inherit"],
});
process.exit(await child.exited);

export {};
