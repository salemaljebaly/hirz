import { createPublicKey, type KeyObject, verify } from "node:crypto";
import { readCertificate, readRequest } from "@hirz/certificates";
import type { mobileFiles } from "../mobile";
import { answers } from "./stand-in";

type Files = Awaited<ReturnType<typeof mobileFiles>>;
type Row = { id: string; attributes: Record<string, string | null> };
export type AppleLoss = { path: string; when: "before" | "after" };
const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().replace("Z", "+00:00");
const refuse = (status: number, code: string) =>
  Response.json(
    { errors: [{ status: String(status), code, title: "x", detail: "What was sent is not told." }] },
    { status },
  );

/**
 * Behaves as the documentation of App Store Connect says: it checks the
 * signature of the token, answers in pages of two, and makes a certificate for
 * the key in a request. A team may have two of each kind.
 */
export async function appleStandIn(files: Files, team = "AB12CD34EF") {
  const keyId = "2X9R4HXF34";
  const issuer = "69a6de70-0000-47e3-e053-5b8c7c11a4d1";
  const key = await files.storeKey(keyId);
  const publicKey = createPublicKey(Buffer.from(key.data, "base64").toString());
  const there: Record<"certificates" | "profiles" | "devices" | "bundleIds", Row[]> = {
    certificates: [],
    profiles: [],
    devices: [],
    bundleIds: [],
  };
  let count = 0;
  const add = (type: keyof typeof there, attributes: Row["attributes"]) => {
    const row = { id: `${type}-${++count}`, attributes };
    there[type].push(row);
    return row;
  };
  const asked: string[] = [];

  const isAllowed = (request: Request) => {
    const [head = "", body = "", signature = ""] = (request.headers.get("authorization") ?? "").slice(7).split(".");
    const read = (part: string) => JSON.parse(Buffer.from(part, "base64url").toString() || "{}");
    const [{ alg, kid }, { iss, aud, iat, exp }] = [read(head), read(body)];
    const fine = verify(
      "sha256",
      Buffer.from(`${head}.${body}`),
      { key: publicKey, dsaEncoding: "ieee-p1363" },
      Buffer.from(signature, "base64url"),
    );
    // Apple takes no token that lives longer than 20 minutes.
    const lives = exp - iat <= 1200 && exp * 1000 > Date.now() && iat * 1000 <= Date.now();
    return fine && alg === "ES256" && kid === keyId && iss === issuer && aud === "appstoreconnect-v1" && lives;
  };
  const list =
    (type: keyof typeof there) =>
    ({ query, request }: { query: URLSearchParams; request: Request }) => {
      const wanted = query.get("filter[profileType]");
      const rows = there[type].filter(({ attributes }) => !wanted || attributes.profileType === wanted);
      const from = Number(query.get("cursor") ?? 0);
      const next = new URL(request.url);
      next.searchParams.set("cursor", String(from + 2));
      return {
        data: rows.slice(from, from + 2).map((row) => ({ type, ...row })),
        links: { self: request.url, ...(rows.length > from + 2 && { next: next.href }) },
      };
    };
  const madeProfile = async (
    type: string,
    name: string,
    app: string,
    certificate: Row,
    udids: string[],
    days = 365,
  ) => {
    const pem = readCertificate(Buffer.from(certificate.attributes.certificateContent!, "base64")).pem;
    const { uuid, file } = await files.profile(app, team, days, { pem }, udids, name);
    return add("profiles", {
      ...{ name, uuid, profileType: type, profileState: "ACTIVE" },
      ...{ profileContent: file.data, expirationDate: inDays(days) },
    });
  };
  const route = answers({
    "GET /v1/certificates": list("certificates"),
    "GET /v1/profiles": list("profiles"),
    "GET /v1/devices": list("devices"),
    "GET /v1/bundleIds": list("bundleIds"),
    "POST /v1/certificates": ({ body }) => {
      const { csrContent, certificateType } = body.data.attributes;
      const same = there.certificates.filter(({ attributes }) => attributes.certificateType === certificateType);
      if (same.length >= 2) return refuse(409, "ENTITY_ERROR.ATTRIBUTE.INVALID");
      const wanted = readRequest(csrContent);
      if (wanted.kind !== "rsa-2048") return refuse(409, "ENTITY_ERROR.ATTRIBUTE.INVALID");
      return { data: addCertificate(wanted.key, certificateType) };
    },
    "POST /v1/profiles": async ({ body }) => {
      const { attributes, relationships } = body.data;
      const of = (type: keyof typeof there, id: string) => there[type].find((one) => one.id === id);
      const app = of("bundleIds", relationships.bundleId.data.id);
      const certificate = of("certificates", relationships.certificates.data[0].id);
      const devices = relationships.devices?.data.map(({ id }: Row) => of("devices", id)!.attributes.udid!) ?? [];
      const needs = attributes.profileType !== "IOS_APP_STORE";
      if (!app || !certificate || needs !== !!devices.length) return refuse(409, "ENTITY_ERROR.RELATIONSHIP.INVALID");
      if (there.profiles.some((one) => one.attributes.name === attributes.name)) return refuse(409, "ENTITY_ERROR");
      const { name, profileType } = attributes;
      return { data: await madeProfile(profileType, name, app.attributes.identifier!, certificate, devices) };
    },
    "POST /v1/devices": ({ body }) => {
      const { name, udid, platform } = body.data.attributes;
      if (platform !== "IOS" || there.devices.some((one) => one.attributes.udid === udid))
        return refuse(409, "ENTITY_ERROR.ATTRIBUTE.INVALID");
      return { data: stand.device(name, udid) };
    },
  });
  function addCertificate(key: KeyObject, certificateType: string, days = 365) {
    const kind = certificateType === "DEVELOPMENT" ? "Development" : "Distribution";
    const name = { commonName: `Apple ${kind}: Harbor Coffee (${team})`, unit: team, organization: "Harbor Coffee" };
    const pem = files.root.sign({ name, key, days, for: "code" });
    return add("certificates", {
      ...{ name: name.commonName, certificateType, expirationDate: inDays(days) },
      certificateContent: pem.replace(/-----[^-]+-----|\s/g, ""),
    });
  }
  const stand = {
    ...{ team, keyId, issuer, key, there, asked },
    /** Loses the answer to the next request that changes something there. */
    lose: undefined as AppleLoss | undefined,
    app: (identifier: string) => add("bundleIds", { identifier, name: identifier, platform: "IOS" }),
    device: (name: string, udid: string, deviceClass = "IPHONE") =>
      add("devices", { name, udid, deviceClass, platform: "IOS", status: "ENABLED" }),
    /** One that was made elsewhere, like in Xcode. */
    certificate: (pem: string, certificateType = "DISTRIBUTION") =>
      add("certificates", {
        ...{ name: "Apple Distribution", certificateType, expirationDate: readCertificate(pem).until.toISOString() },
        certificateContent: pem.replace(/-----[^-]+-----|\s/g, ""),
      }),
    profile: madeProfile,
    writes: () => asked.filter((one) => !one.startsWith("GET ")),
    route: async (request: Request) => {
      if (!isAllowed(request)) return refuse(401, "NOT_AUTHORIZED");
      const { pathname } = new URL(request.url);
      asked.push(`${request.method} ${pathname}`);
      const lost = request.method !== "GET" && stand.lose?.path === pathname && stand.lose.when;
      if (lost) stand.lose = undefined;
      const gone = Object.assign(new Error("The operation timed out."), { name: "TimeoutError" });
      if (lost === "before") throw gone;
      const answer = await route(request);
      if (lost === "after") throw gone;
      return answer;
    },
  };
  return stand;
}
