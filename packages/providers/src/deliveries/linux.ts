import { quoted, type Server } from "../identities/ssh-server";
import { pemsOf } from "../sync";
import { delivering } from "./delivery";
import { type FileHost, filesOn } from "./files";

const [fresh, spare] = [".hirz-new", ".hirz-old"];
export const linuxDelivery = delivering<Server, "linux-server">("linux-server", {
  to(server, settings) {
    const { folder, sudo, mode, keyMode, owner, group } = settings;
    const base = folder.replace(/\/+$/, "");
    const at = (name: string) => quoted(`${base}/${name}`);
    const run = (lines: string[], input?: string) =>
      server.as((run) => run(`${sudo ? "sudo -n " : ""}sh -c ${quoted(["set -e", ...lines].join("\n"))}`, input));
    /** A link such as those of certbot stays a link, and what it points to changes. */
    const each = (names: string[], work: (name: string) => string[]) =>
      names.flatMap((name) => [`f=$(readlink -f ${at(name)} || echo ${at(name)})`, ...work(name)]);
    const whom = [owner, group && `:${group}`].filter(Boolean).join("");
    const host: FileHost = {
      title: "The server",
      path: (name) => `${base}/${name}`,
      async read(name, how) {
        const show =
          how === "sum"
            ? `sha256sum < ${at(name)}`
            : `sed -n '/-----BEGIN CERTIFICATE-----/,/-----END CERTIFICATE-----/p' ${at(name)}`;
        const said = await run([`[ ! -e ${at(name)} ] || ${show}`]);
        return how === "sum" ? /^[0-9a-f]{64}/.exec(said)?.[0] : pemsOf(said)[0];
      },
      write: (parts) =>
        run(
          // Nobody else may read it, not even for the moment before it gets its rights.
          parts.flatMap(({ name, secret }) => [
            `umask 077; rm -f ${at(name + fresh)}`,
            `IFS= read -r line; printf %s "$line" | base64 -d > ${at(name + fresh)}`,
            ...(whom ? [`chown ${quoted(whom)} ${at(name + fresh)}`] : []),
            `chmod ${secret ? keyMode : mode} ${at(name + fresh)}`,
          ]),
          parts.map(({ data }) => `${data}\n`).join(""),
        ),
      swap: (names) =>
        run(
          each(names, (name) => [
            `if [ -e ${at(name + fresh)} ]; then`,
            `if [ -e "$f" ]; then cp -p "$f" ${at(name + spare)}; else rm -f ${at(name + spare)}; fi`,
            `mv -f ${at(name + fresh)} "$f"; fi`,
          ]),
        ),
      back: (names) =>
        run(
          each(names, (name) => [
            `if [ -e ${at(name + spare)} ]; then cp -p ${at(name + spare)} "$f"; else rm -f "$f"; fi`,
          ]),
        ),
      clean: (names) => run(names.map((name) => `rm -f ${at(name + spare)}`)),
      async command(text) {
        const said = await run([
          `if out=$(timeout 120 sh -c ${quoted(text)} 2>&1 </dev/null); then echo ok; else printf 'failed %s' "$(printf %s "$out" | tail -c 300)"; fi`,
        ]);
        return said.startsWith("ok") ? undefined : said.slice(7) || "It ended with an error.";
      },
    };
    return filesOn(host, settings);
  },
});
