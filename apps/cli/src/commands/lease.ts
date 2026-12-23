import { rmSync, writeFileSync } from "node:fs";
import { ApiError, contract } from "@hirz/contracts";
import { command } from "../command";
import { exits, Stop, usage } from "../output";
import { endOf, Programs, programOptions } from "../program";

const units = { s: 1, m: 60, h: 3600, d: 86_400 };
export function secondsOf(text: string) {
  const [, number, unit] = /^(\d+)([smhd]?)$/.exec(text) ?? [];
  if (!number) throw usage(`${text} is not a time. Write it like 15m, 2h or 1d.`);
  return Number(number) * units[(unit || "s") as keyof typeof units];
}
const pairs = (all: string[] = []) =>
  all.map((text) => {
    const at = text.indexOf("=");
    if (at < 1 || at === text.length - 1) throw usage(`${text} should look like url=DATABASE_URL.`);
    return [text.slice(0, at), text.slice(at + 1)] as const;
  });
/** `orders` and `privateKey` make `ORDERS_PRIVATE_KEY`. */
const variable = (name: string, field: string) =>
  `${name.replaceAll("-", "_")}_${field.replace(/[A-Z]/g, (letter) => `_${letter}`)}`.toUpperCase();

export const lease = command({
  name: "lease",
  about: "Get a credential of your own for a short time. It ends together with the program",
  takes: "<dynamic secret> -- <program> [arguments]",
  options: {
    for: { type: "string", about: "How long: 15m, 2h, 1d. While the program runs it is made longer when it can be" },
    as: { type: "string", multiple: true, about: "The variable for a part of it: url=DATABASE_URL" },
    file: {
      type: "string",
      multiple: true,
      about: "Write a part to a file that is deleted at the end: privateKey=./id",
    },
    ...programOptions,
  },
  examples: [
    "hirz lease orders --as url=DATABASE_URL -- npm run migrate",
    "hirz lease servers --file privateKey=./id --file certificate=./id-cert.pub -- ssh -i ./id deploy@web-1",
    "hirz lease orders --for 15m --reveal",
  ],
  async run(context, [name, ...args], options) {
    const { out, project, call } = context;
    if (!name) throw usage("Name a dynamic secret.");
    if (!args.length && !options.reveal)
      throw usage("Name a program after `--`, or add --reveal to print the credential.");
    const [as, files] = [pairs(options.as), pairs(options.file)];
    const given = options.for ? { seconds: secondsOf(options.for) } : {};
    const leased = await call(contract.dynamic.lease, { project, dynamic: name, body: given });
    const { id } = leased;
    const end = async () => {
      for (let tries = 0; tries < 3; tries++)
        try {
          await call(contract.dynamic.end, { project, lease: id, body: {} });
          return;
        } catch (error) {
          if (error instanceof ApiError && error.status > 0 && error.status < 500) return;
          await Bun.sleep(500 * (tries + 1));
        }
      out.note(`The server does not answer. The credential ends by itself at ${leased.expiresAt}.`);
    };
    const values = Object.fromEntries(Object.entries(leased.fields).map(([field, { value }]) => [field, value]));
    if (!args.length) {
      out.print(leased, () =>
        [
          ...Object.entries(values).map(([field, value]) => `${field}  ${value}`),
          out.dim(`It works until ${leased.expiresAt}.`),
        ].join("\n"),
      );
      return;
    }
    const written: string[] = [];
    let timer: Timer | undefined;
    try {
      for (const [field] of [...as, ...files])
        if (values[field] === undefined)
          throw new Stop(
            `${name} has no ${field}. It has: ${Object.keys(values).join(", ")}.`,
            "no_field",
            exits.usage,
          );
      for (const [field, path] of files) {
        // Never over something that is there: it would be gone at the end.
        writeFileSync(path, values[field]!, { mode: 0o600, flag: "wx" });
        written.push(path);
      }
      const own = Object.fromEntries(as);
      const programs = new Programs(context, args, options);
      const child = programs.start(
        Object.fromEntries(
          Object.entries(values).map(([field, value]) => [own[field] ?? variable(name, field), value]),
        ),
      );
      const longer = (expiresAt: string) => {
        const left = Date.parse(expiresAt) - Date.now();
        timer = setTimeout(
          async () => {
            try {
              const next = await call(contract.dynamic.renew, { project, lease: id, body: given });
              if (next.expiresAt > expiresAt) return longer(next.expiresAt);
              out.note(`The credential cannot last longer. It ends at ${next.expiresAt}.`);
            } catch (error) {
              const over = error instanceof ApiError && error.status > 0 && error.status < 500;
              if (over || Date.parse(expiresAt) < Date.now())
                return out.note(`The credential could not be made longer. It ends at ${expiresAt}.`);
              longer(expiresAt);
            }
          },
          Math.min(Math.max(left * (2 / 3), 1000), 2 ** 31 - 1),
        );
      };
      if (leased.renews) longer(leased.expiresAt);
      return await endOf(child);
    } finally {
      clearTimeout(timer);
      for (const path of written) rmSync(path, { force: true });
      await end();
    }
  },
});
