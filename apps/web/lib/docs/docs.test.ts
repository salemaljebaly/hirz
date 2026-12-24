import { expect, test } from "bun:test";
import { domainOf, places, stepsFor, type Wish } from "./deploy";
import { canFill, fill, projectOf, serverOf } from "./fill";
import { elsewhere, fillReferences } from "./references";
import { commandOf, curlOf, type Shape } from "./request";

test("a sample gets the server and the project of the reader, and nothing else in it changes", () => {
  const mine = { server: "vault.acme.dev:8443", project: "orders" };
  expect(fill("hirz login https://hirz.example.com", mine)).toBe("hirz login https://vault.acme.dev:8443");
  expect(fill("host: secrets.example.com", mine)).toBe("host: vault.acme.dev");
  expect(fill("hirz ls --project shop --env dev", mine)).toBe("hirz ls --project orders --env dev");
  expect(fill("curl /v1/projects/shop/secrets", mine)).toBe("curl /v1/projects/orders/secrets");
  for (const text of ["cd shop", "--project shopping", "https://shop.example.com", "$& $1 https://example.com"])
    expect(fill(text, mine)).toBe(text);
  expect(fill("hirz link shop", { server: "", project: "" })).toBe("hirz link shop");
  expect(canFill("hirz link shop")).toBe(true);
  expect(canFill("npm start")).toBe(false);
});

test("only an address and a name get into a command", () => {
  expect(serverOf(" https://Vault.acme.dev/ ")).toBe("https://vault.acme.dev");
  expect(serverOf("http://localhost:3000")).toBe("http://localhost:3000");
  for (const bad of ["", "a b", "x.dev; id", "$(id)", "https://a.dev/`id`", "javascript:alert(1)"])
    expect([bad, serverOf(bad), projectOf(bad), domainOf(bad)]).toEqual([bad, undefined, undefined, ""]);
  const wish = { domain: "x.dev; id", backups: true, ingress: "nginx", safe: true } satisfies Omit<Wish, "place">;
  for (const place of places) expect(JSON.stringify(stepsFor({ place, ...wish }))).not.toContain("; id");
});

test("a request is written for a shell, whatever the values are", async () => {
  const shape: Shape = {
    id: "secrets.write",
    method: "POST",
    path: "/v1/projects/{project}/secrets",
    parts: [
      { name: "project", in: "path", needed: true },
      { name: "path", in: "query", needed: false },
    ],
    body: "{}",
  };
  const values = { project: "a b", path: "/it's & more" };
  const body = '{\n  "value": "it\'s $HOME `id`"\n}';
  const said = async (command: string, name: string) => {
    const text = `${name}() { printf '%s\\n' "$@"; }\n${command}`;
    const env = { HIRZ_URL: "https://hirz.example.com", HIRZ_TOKEN: "t" };
    return (await new Response(Bun.spawn(["sh", "-c", text], { env }).stdout).text()).trimEnd().split("\n");
  };
  const sent = JSON.stringify(JSON.parse(body));
  expect(await said(curlOf(shape, values, body), "curl")).toEqual([
    ...["-fsS", "-X", "POST"],
    "https://hirz.example.com/v1/projects/a%20b/secrets?path=%2Fit%27s+%26+more",
    ...["-H", "Authorization: Bearer t", "-H", "Content-Type: application/json", "-d", sent],
  ]);
  expect(await said(commandOf(shape, values, body), "hirz")).toEqual([
    ...["call", "secrets.write", "project=a b", "path=/it's & more", "--body", sent],
  ]);
});

test("references are filled in, and what is wrong is said where it is", () => {
  const made = (text: string) => fillReferences(text, elsewhere);
  const to = (name: string) => `\${${name}}`;
  expect(made(`A=1\nB=${to("A")}-${to("staging.shared.API_URL")}\nC=$${to("A")}`)).toEqual([
    { name: "A", value: "1" },
    { name: "B", value: "1-https://staging.example.com" },
    { name: "C", value: to("A") },
  ]);
  expect(made(`A=${to("B")}\nB=${to("A")}\nC=${to("D")}\nE=ok`)).toEqual([
    { name: "A", problem: "circle", of: "A" },
    { name: "B", problem: "circle", of: "B" },
    { name: "C", problem: "missing", of: "D" },
    { name: "E", value: "ok" },
  ]);
  expect(made(`A=${to("toString")}`)).toEqual([{ name: "A", problem: "missing", of: "toString" }]);
});
