import { repository } from "./pages";

export const places = ["docker", "server", "kubernetes", "aws", "google", "azure"] as const;
export type Place = (typeof places)[number];
export type Wish = {
  place: Place;
  /** Empty when there is none yet. */
  domain: string;
  /** A copy of the backups in a storage. */
  backups: boolean;
  ingress: "nginx" | "traefik";
  /** Three members of the database, or one for a trial. */
  safe: boolean;
};
export type Step = {
  does: "get" | "settings" | "start" | "backups" | "watch" | "open";
  language: string;
  text: string;
};

/** A domain goes into a command, so it has to be one. */
export const domainOf = (text: string) =>
  text
    .trim()
    .toLowerCase()
    .match(/^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/)?.[0] ?? "";

const release = `${repository}/releases/latest/download`;
const template = `${repository.replace("github.com", "raw.githubusercontent.com")}/main/deploy/azure/hirz.json`;
const sh = (does: Step["does"], ...lines: string[]): Step => ({ does, language: "sh", text: lines.join("\n") });
const clone = sh("get", `git clone ${repository} && cd hirz`);

const steps: Record<Place, (wish: Omit<Wish, "place">) => Step[]> = {
  docker: ({ domain }) =>
    domain
      ? [
          clone,
          sh("settings", "# .env", `HIRZ_DOMAIN=${domain}`, `HIRZ_URL=https://${domain}`),
          sh("start", "docker compose --profile https up -d --wait"),
        ]
      : [
          clone,
          sh("start", "docker compose up -d --wait"),
          { does: "open", language: "text", text: "http://localhost:3000" },
        ],
  server: ({ domain, backups }) => [
    sh("start", `curl -fsSL ${release}/install.sh | sudo sh${domain && ` -s -- --domain ${domain}`}`),
    ...(backups
      ? [
          sh(
            "backups",
            "sudo hirz-server set 'HIRZ_BACKUPS_TO=s3://my-bucket/hirz?region=eu-west-1' AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY",
            "sudo hirz-server backup",
          ),
        ]
      : []),
  ],
  kubernetes: ({ domain, ingress, safe }) => [
    {
      does: "settings",
      language: "yaml",
      text: [
        "# values.yaml",
        `url: https://${domain || "secrets.example.com"}`,
        "ingress:",
        "  enabled: true",
        `  className: ${ingress}`,
        "  annotations: { cert-manager.io/cluster-issuer: letsencrypt }",
        "  tlsSecret: hirz-certificate",
        ...(safe ? [] : ["database:", "  replicas: 1"]),
      ].join("\n"),
    },
    sh("start", `helm install hirz ${release}/hirz-chart.tgz --namespace hirz --create-namespace --values values.yaml`),
    sh("watch", "kubectl rollout status deployment/hirz-web --namespace hirz"),
  ],
  aws: ({ domain }) => [
    clone,
    sh(
      "start",
      `aws cloudformation deploy --stack-name hirz --template-file deploy/aws/hirz.yaml --capabilities CAPABILITY_IAM${domain && ` --parameter-overrides Domain=${domain}`}`,
    ),
    sh("open", "aws cloudformation describe-stacks --stack-name hirz --query 'Stacks[0].Outputs'"),
  ],
  google: ({ domain }) => [clone, sh("start", `sh deploy/google-cloud/hirz.sh up${domain && ` --domain ${domain}`}`)],
  azure: () => [
    {
      does: "open",
      language: "text",
      text: `https://portal.azure.com/#create/Microsoft.Template/uri/${encodeURIComponent(template)}`,
    },
  ],
};
/** The commands for one way to run the server. They are the ones of the guides, with the wishes of the reader in them. */
export const stepsFor = ({ place, ...wish }: Wish) => steps[place]({ ...wish, domain: domainOf(wish.domain) });

/** The page that explains a place. */
export const guideOf = (place: Place) =>
  place === "docker" ? "self-hosting" : `deploy/${place === "server" || place === "kubernetes" ? place : "clouds"}`;
