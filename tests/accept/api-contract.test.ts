import { afterAll, beforeAll, expect, test } from "bun:test";
import { version } from "@hirz/config";
import { type AnyContract, contract, toOpenApi } from "@hirz/contracts";
import { organizationActions, projectActions } from "@hirz/permissions";
import { type TestServer, testServer } from "../support/server";

let server: TestServer;
beforeAll(async () => {
  server = await testServer();
}, 60_000);
afterAll(() => server.stop());
const routes = Object.entries(contract as AnyContract).flatMap(([group, list]) =>
  Object.entries(list).map(([name, route]) => ({ id: `${group}.${name}`, route })),
);

test("the generated file is the contract of this commit", async () => {
  const file = await Bun.file(`${import.meta.dir}/../../packages/contracts/openapi.json`).json();
  expect(file).toEqual(JSON.parse(JSON.stringify(toOpenApi(contract, version))));
});

test("every route of the contract is served, and nothing else is", () => {
  expect([...server.api.entries.keys()].sort()).toEqual(routes.map((r) => r.id).sort());
});

test("every route declares its permission, and it exists", () => {
  const known = ["public", "signed-in", "server", ...Object.keys(organizationActions), ...Object.keys(projectActions)];
  for (const { id, route } of routes) expect({ id, known: known.includes(route.access) }).toEqual({ id, known: true });
});

test("without signing in, only public routes answer", async () => {
  const client = server.client();
  for (const { id, route } of routes) {
    const path = route.path.replace(/\{\w+\}/g, "x");
    const { status } = await client.fetch(path, {
      method: route.method,
      ...(route.body && { body: {} }),
    });
    if (route.access === "public")
      expect({ id, status: [200, 400, 404].includes(status) }).toEqual({ id, status: true });
    else expect({ id, status }).toEqual({ id, status: 401 });
  }
});

test("a route that changes something is not a GET, and every two routes differ", () => {
  const seen = new Set<string>();
  for (const { route } of routes) {
    const key = `${route.method} ${route.path.replace(/\{\w+\}/g, "{}")}`;
    expect(seen.has(key)).toBe(false);
    seen.add(key);
    if (route.agent === "write" || route.agent === "confirm") expect(route.method).not.toBe("GET");
  }
});
