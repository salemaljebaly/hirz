// Lets the shared behaviour tests use this SDK: one JSON command per line, one answer per line.
import { inspect } from "node:util";
import { ApiError, contract, Hirz } from "./src";

let client!: Hirz;
const changes: string[][] = [];
const run: Record<string, (it: any) => unknown> = {
  open: (it) => {
    client = new Hirz(it);
  },
  get: async (it) => ({ value: await client.get(it.name) }),
  many: async (it) => ({ values: await Promise.all(Array.from({ length: it.times }, () => client.get(it.name))) }),
  all: async () => ({ values: await client.all() }),
  set: (it) => client.set(it.values, it.message),
  delete: (it) => client.delete(it.names),
  listen: () => void client.onChange((names) => changes.push(names)),
  changes: () => ({ changes }),
  show: () => ({ text: `${client} ${inspect(client, { showHidden: true, depth: 9 })} ${JSON.stringify(client)}` }),
  call: async () => ({ answer: await client.api(contract.projects.list) }),
  close: () => client.close(),
};
for await (const line of console) {
  const it = JSON.parse(line);
  let answer: unknown;
  try {
    answer = (await run[it.do]!(it)) ?? {};
  } catch (error) {
    const { message } = error as Error;
    answer = {
      error:
        error instanceof ApiError
          ? { status: error.status, code: error.code, message }
          : { status: 0, code: "wrong_use", message },
    };
  }
  console.log(JSON.stringify(answer));
}
