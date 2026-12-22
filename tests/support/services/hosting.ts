import { openSealedBox } from "@hirz/crypto";
import { answers, Shelf, type StandIns, withToken } from "./stand-in";

const box = {
  private: "80fcb6c76a7f42283b3626cd3e0ff5bb2bef0ec2029a65171e4facba6869eb06",
  public: "e70f542f9ffb261522bf6b8869d40b1e7fe1e9369cb5637ade2be0236629a449",
};
const open = (text: string) => openSealedBox(Buffer.from(box.private, "hex"), Buffer.from(text, "base64")).toString();

export const hosting = {
  github() {
    const there = new Shelf();
    const base = "/repos/acme/shop/actions/secrets";
    const key = Buffer.from(box.public, "hex").toString("base64");
    return {
      connection: ["github", { token: "github-token" }],
      target: { owner: "acme", repository: "shop" },
      there,
      routes: {
        "api.github.com": answers(
          {
            "GET /user": () => ({ login: "octocat" }),
            "GET /user/orgs": () => [{ login: "acme" }],
            "GET /orgs/acme/repos": () => [{ name: "shop", full_name: "acme/shop" }],
            [`GET ${base}`]: ({ query }) => {
              const from = (Number(query.get("page")) - 1) * 100;
              const secrets = there.list.map(({ key, at }) => ({ name: key, created_at: at, updated_at: at }));
              return { total_count: secrets.length, secrets: secrets.slice(from, from + 100) };
            },
            [`GET ${base}/public-key`]: () => ({ key_id: "1", key }),
            [`PUT ${base}/{name}`]: ({ params, body }) => {
              if (body.key_id !== "1") return 422;
              const known = there.rows.has(params.name!);
              there.set(params.name!, open(body.encrypted_value));
              return known ? undefined : Response.json({}, { status: 201 });
            },
            [`DELETE ${base}/{name}`]: ({ params }) => (there.delete(params.name!) ? undefined : 404),
          },
          withToken("github-token"),
        ),
      },
    };
  },
} satisfies StandIns;
