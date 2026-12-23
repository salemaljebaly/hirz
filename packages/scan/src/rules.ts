import { entropy, isStandIn, wordiness } from "./values";

/** A token that says itself what it is. The first group is the secret, or the whole match. */
export type Rule = {
  id: string;
  title: string;
  /** One of these stands in every text that the pattern can match, in small letters. It makes the search fast. */
  hints: string[];
  find: RegExp;
  /** For patterns that a plain word can match as well. */
  sure?: (value: string) => boolean;
};
const start = `(?<![A-Za-z0-9_/+.-])`;
const stop = `(?![A-Za-z0-9_/+-])`;

/** Below this, an ending is typed by hand: `xxxx`, `1234`, `YOUR_TOKEN_HERE`. */
const alive = (value: string) => entropy(value) > 2.5 && !isStandIn(value);
const rule = (id: string, title: string, hints: string | string[], pattern: string, sure = alive): Rule => ({
  id,
  title,
  hints: [hints].flat(),
  find: new RegExp(`${start}${pattern}${stop}`, "g"),
  sure,
});
/** Letters only, so a name in a program could look the same. */
const noWords = (value: string) => alive(value) && wordiness(value) < 0.7;

export const rules: Rule[] = [
  rule(
    "aws-access-key",
    "AWS access key",
    ["akia", "asia", "abia", "acca", "a3t"],
    "(?:A3T[A-Z0-9]|A(?:KIA|SIA|BIA|CCA))[A-Z2-7]{16}",
    (value) => alive(value) && /\d/.test(value.slice(4)),
  ),
  rule(
    "aws-bedrock-key",
    "Amazon Bedrock API key",
    ["abskqmvkcm9ja0", "bedrock-api-key-"],
    "(?:ABSKQmVkcm9ja0FQSUtleS1[A-Za-z0-9+/]{80,}={0,2}|bedrock-api-key-YmVkcm9jay5hbWF6b25hd3MuY29t[A-Za-z0-9+/=_%.-]*)",
  ),
  rule("azure-client-secret", "Microsoft Entra client secret", "q~", "[A-Za-z0-9_~.]{3}\\dQ~[A-Za-z0-9_~.-]{31,34}"),
  rule(
    "azure-storage-key",
    "Azure storage or service key",
    ["accountkey=", "sharedaccesskey="],
    "(?:AccountKey|SharedAccessKey)=([A-Za-z0-9+/]{43}(?:[A-Za-z0-9+/]{43}=)?=)",
  ),
  rule("gcp-api-key", "Google API key", "aiza", "AIza[\\w-]{35}"),
  rule("gcp-client-secret", "Google OAuth client secret", "gocspx-", "GOCSPX-[\\w-]{28}"),
  rule("gcp-access-token", "Google access token", "ya29.", "ya29\\.[\\w-]{40,}"),
  rule("alibaba-access-key", "Alibaba Cloud access key", "ltai", "LTAI[A-Za-z0-9]{12,20}"),
  rule(
    "yandex-key",
    "Yandex Cloud key",
    ["aqvn", "yca", "ycb", "ycc", "ycd", "yce", "ycm", "yco", "ycp", "t1."],
    "(?:AQVN[\\w-]{35,38}|YC[A-Za-z0-9_-]{38}|t1\\.[A-Za-z0-9_-]+={0,2}\\.[A-Za-z0-9_-]{86}={0,2})",
  ),
  rule("digitalocean-token", "DigitalOcean token", "_v1_", "do[opr]_v1_[a-f0-9]{64}"),
  rule("cloudflare-origin-key", "Cloudflare origin CA key", "v1.0-", "v1\\.0-[a-f0-9]{24}-[a-f0-9]{146}"),
  rule("adobe-secret", "Adobe client secret", "p8e-", "p8e-[a-zA-Z0-9]{32}"),
  rule("heroku-key", "Heroku API key", "hrku-", "HRKU-AA[\\w-]{58}"),
  rule(
    "fly-token",
    "Fly.io token",
    ["fo1_", "fm1a_", "fm1r_", "fm2_"],
    "(?:fo1_[\\w-]{43}|fm1[ar]_[A-Za-z0-9+/]{100,}={0,3}|fm2_[A-Za-z0-9+/]{100,}={0,3})",
  ),
  rule("scalingo-token", "Scalingo token", "tk-us-", "tk-us-[\\w-]{48}"),
  rule("supabase-key", "Supabase key", ["sbp_", "sb_secret_"], "(?:sbp_(?:v0_)?[a-f0-9]{40}|sb_secret_[\\w-]{31,})"),
  rule("neon-key", "Neon API key", "napi_", "napi_[a-z0-9]{64}"),
  rule("planetscale-token", "PlanetScale credential", "pscale_", "pscale_(?:tkn|pw|oauth)_[\\w=.-]{32,64}"),
  rule("databricks-token", "Databricks token", "dapi", "dapi[a-f0-9]{32}(?:-\\d)?"),
  rule("clickhouse-key", "ClickHouse Cloud key", "4b1d", "4b1d[A-Za-z0-9]{38}"),
  rule("terraform-token", "HCP Terraform token", ".atlasv1.", "[A-Za-z0-9]{14}\\.atlasv1\\.[\\w=-]{60,70}"),
  rule(
    "vault-token",
    "Vault token",
    ["hvs.", "hvb.", "s."],
    "(?:hvs\\.[\\w-]{90,120}|hvb\\.[\\w-]{130,300}|s\\.[A-Za-z0-9]{24})",
    (value) =>
      alive(value) &&
      (value.length > 30 || (/\d/.test(value) && /[A-Z]/.test(value) && wordiness(value.slice(2)) < 0.65)),
  ),
  rule(
    "doppler-token",
    "Doppler token",
    "dp.",
    "dp\\.(?:pt|ct|st(?:\\.[\\w-]{2,35})?|sa|scim|audit)\\.[A-Za-z0-9]{40,44}",
  ),
  rule(
    "1password-key",
    "1Password secret key",
    "a3-",
    "A3-[A-Z0-9]{6}-(?:[A-Z0-9]{11}|[A-Z0-9]{6}-[A-Z0-9]{5})-[A-Z0-9]{5}-[A-Z0-9]{5}-[A-Z0-9]{5}",
  ),
  rule("1password-token", "1Password service account token", "ops_eyj", "ops_eyJ[A-Za-z0-9+/_-]{200,}={0,3}"),
  rule("age-key", "age secret key", "age-secret-key-1", "AGE-SECRET-KEY-1[QPZRY9X8GF2TVDW0S3JN54KHCE6MUA7L]{58}"),
  rule(
    "github-token",
    "GitHub token",
    ["ghp_", "gho_", "ghu_", "ghs_", "ghr_", "github_pat_"],
    "(?:gh[pousr]_[A-Za-z0-9]{36,255}|github_pat_\\w{82})",
  ),
  rule(
    "gitlab-token",
    "GitLab token",
    [
      "glpat-",
      "glptt-",
      "gldt-",
      "glcbt-",
      "glffct-",
      "glft-",
      "glimt-",
      "glagent-",
      "gloas-",
      "glrt-",
      "glsoat-",
      "gr1348941",
    ],
    "(?:gl(?:pat|dt|ffct|ft|imt|agent|oas|rt|soat|ptt)-[\\w-]{20,300}(?:\\.[0-9a-z]{2,}(?:\\.[0-9a-z]+)?)?|glcbt-[\\w-]{1,5}_[\\w-]{20}|GR1348941[\\w-]{20})",
    (value) => alive(value) && !isStandIn(value.replace(/^GR1348941|^gl\w+-/, "")),
  ),
  rule("gitlab-session", "GitLab session", "_gitlab_session=", "_gitlab_session=([0-9a-z]{32})"),
  rule(
    "bitbucket-token",
    "Bitbucket or Atlassian token",
    ["atatt3", "atbb", "atctt3"],
    "(?:AT(?:ATT|CTT)3[\\w=-]{100,}|ATBB[A-Za-z0-9]{32})",
  ),
  rule("npm-token", "npm token", "npm_", "npm_[A-Za-z0-9]{36}"),
  rule("pypi-token", "PyPI token", "pypi-ageichlwas5vcmc", "pypi-AgEIcHlwaS5vcmc[\\w-]{50,1000}"),
  rule("rubygems-token", "RubyGems token", "rubygems_", "rubygems_[a-f0-9]{48}"),
  rule("clojars-token", "Clojars token", "clojars_", "CLOJARS_[A-Za-z0-9]{60}"),
  rule("docker-token", "Docker Hub token", ["dckr_pat_", "dckr_oat_"], "dckr_[po]at_[\\w-]{27,}"),
  rule("artifactory-token", "Artifactory token", ["akcp", "cmvmd"], "(?:AKCp[A-Za-z0-9]{69}|cmVmd[A-Za-z0-9]{59})"),
  rule("nuget-key", "NuGet API key", "oy2", "oy2[a-z0-9]{43}"),
  rule("sourcegraph-token", "Sourcegraph token", "sgp_", "sgp_(?:(?:[a-fA-F0-9]{16}|local)_)?[a-fA-F0-9]{40}"),
  rule("postman-key", "Postman API key", "pmak-", "PMAK-[a-f0-9]{24}-[a-f0-9]{34}"),
  rule("pulumi-token", "Pulumi token", "pul-", "pul-[a-f0-9]{40}"),
  rule("prefect-token", "Prefect token", "pnu_", "pnu_[A-Za-z0-9]{36}"),
  rule("harness-token", "Harness token", ["pat.", "sat."], "[ps]at\\.[\\w-]{22}\\.[A-Za-z0-9]{24}\\.[A-Za-z0-9]{20}"),
  rule(
    "octopus-key",
    "Octopus Deploy API key",
    "api-",
    "API-[A-Z0-9]{26}",
    (value) =>
      noWords(value.slice(4)) && (value.match(/\d/g)?.length ?? 0) > 2 && (value.match(/[A-Z]/g)?.length ?? 0) > 9,
  ),
  rule("openshift-token", "OpenShift token", "sha256~", "sha256~[\\w-]{43}"),
  rule(
    "infracost-key",
    "Infracost API key",
    "ico-",
    "ico-[A-Za-z0-9]{32}",
    (value) => alive(value) && /[A-Z]/.test(value),
  ),
  rule("buildkite-token", "Buildkite token", "bkua_", "bkua_[a-f0-9]{40}"),
  rule("circleci-token", "CircleCI token", "ccipat_", "CCIPAT_[A-Za-z0-9]{22}_[a-f0-9]{40}"),
  rule(
    "tailscale-key",
    "Tailscale key",
    "tskey-",
    "tskey-(?:api|auth|client|scim|webhook)-[A-Za-z0-9]+-[A-Za-z0-9]{20,}",
  ),
  rule("netlify-token", "Netlify token", "nfp_", "nfp_[A-Za-z0-9]{36}"),
  rule("hirz-token", "Hirz token", "hz", "hz[pacimsdorgnkx]_[A-Za-z0-9_-]{32,}"),
  rule(
    "stripe-key",
    "Stripe key",
    ["sk_test_", "sk_live_", "sk_prod_", "rk_test_", "rk_live_", "rk_prod_", "whsec_"],
    "(?:[sr]k_(?:test|live|prod)_[A-Za-z0-9]{10,99}|whsec_[A-Za-z0-9+/]{32,}={0,2})",
  ),
  rule(
    "square-token",
    "Square token",
    ["eaaa", "sq0atp-", "sq0csp-"],
    "(?:EAAA[\\w-]{60}|sq0atp-[\\w-]{22}|sq0csp-[\\w-]{43})",
  ),
  rule(
    "shopify-token",
    "Shopify token",
    ["shpat_", "shpca_", "shppa_", "shpss_"],
    "shp(?:at|ca|pa|ss)_[a-fA-F0-9]{32}",
  ),
  rule("shippo-token", "Shippo token", "shippo_", "shippo_(?:live|test)_[a-f0-9]{40}"),
  rule("easypost-key", "EasyPost API key", ["ezak", "eztk"], "EZ[AT]K[A-Za-z0-9]{54}"),
  rule("duffel-token", "Duffel token", "duffel_", "duffel_(?:test|live)_[\\w=-]{43}"),
  rule(
    "flutterwave-key",
    "Flutterwave key",
    ["flwpubk", "flwseck"],
    "FLW(?:PUBK|SECK)(?:_TEST)?-(?:[a-z0-9]{32}-X|[a-z0-9]{12})",
  ),
  rule("razorpay-key", "Razorpay key", "rzp_", "rzp_(?:live|test)_[A-Za-z0-9]{14}"),
  rule("frameio-token", "Frame.io token", "fio-u-", "fio-u-[\\w=-]{64}"),
  rule("anthropic-key", "Anthropic API key", "sk-ant-", "sk-ant-(?:api|admin)\\d{2}-[\\w-]{80,110}AA"),
  rule(
    "openai-key",
    "OpenAI API key",
    ["t3blbkfj", "sk-proj-", "sk-svcacct-", "sk-admin-"],
    "sk-(?:(?:proj|svcacct|admin)-)?[\\w-]{20,}T3BlbkFJ[\\w-]{20,}",
  ),
  rule("huggingface-token", "Hugging Face token", ["hf_", "api_org_"], "(?:hf_|api_org_)[A-Za-z0-9]{34}", (value) =>
    noWords(value.replace(/^(?:hf|api_org)_/, "")),
  ),
  rule("groq-key", "Groq API key", "gsk_", "gsk_[A-Za-z0-9]{52}"),
  rule("xai-key", "xAI API key", "xai-", "xai-[A-Za-z0-9]{80}"),
  rule("replicate-token", "Replicate token", "r8_", "r8_[A-Za-z0-9]{37}"),
  rule("perplexity-key", "Perplexity API key", "pplx-", "pplx-[A-Za-z0-9]{48}"),
  rule(
    "slack-token",
    "Slack token",
    ["xoxb-", "xoxp-", "xoxa-", "xoxr-", "xoxs-", "xoxo-", "xoxe", "xapp-"],
    "(?:xox[bp]-\\d{8,14}-[A-Za-z0-9-]{14,}|xox[arso]-\\d[A-Za-z0-9-]{10,}|xoxe(?:\\.xox[bp])?-\\d-[A-Za-z0-9]{40,}|xapp-\\d-[A-Z0-9]+-\\d+-[a-z0-9]+)",
  ),
  {
    ...rule("slack-webhook", "Slack webhook", "hooks.slack.com/", ""),
    find: /hooks\.slack\.com\/(?:services|workflows|triggers)\/([A-Za-z0-9+/]{43,80})/g,
  },
  {
    ...rule("teams-webhook", "Microsoft Teams webhook", "webhook.office.com/", ""),
    find: /[a-z0-9]+\.webhook\.office\.com\/webhookb2\/([\w@-]{36,}\/IncomingWebhook\/[a-z0-9]{32}\/[\w-]{30,})/gi,
  },
  {
    ...rule("discord-webhook", "Discord webhook", "/api/webhooks/", ""),
    find: /discord(?:app)?\.com\/api\/webhooks\/(\d{17,20}\/[\w-]{60,})/g,
  },
  rule(
    "discord-token",
    "Discord bot token",
    ["m", "n", "o"],
    "[MNO][A-Za-z\\d_-]{23,27}\\.[\\w-]{6}\\.[\\w-]{27,40}",
    noWords,
  ),
  rule("telegram-token", "Telegram bot token", ":a", "\\d{5,16}:A[\\w-]{34}"),
  rule("twilio-key", "Twilio API key", "sk", "SK[a-f0-9]{32}"),
  rule("sendgrid-key", "SendGrid API key", "sg.", "SG\\.[\\w=.-]{66}", noWords),
  rule("brevo-key", "Brevo API key", "xkeysib-", "xkeysib-[a-f0-9]{64}-[A-Za-z0-9]{16}"),
  rule("mailgun-key", "Mailgun key", "key-", "(?:pub)?key-[a-f0-9]{32}"),
  rule("mailchimp-key", "Mailchimp API key", "-us", "[a-f0-9]{32}-us\\d{1,2}"),
  rule("resend-key", "Resend API key", "re_", "re_[A-Za-z0-9]{8}_[A-Za-z0-9]{24}", noWords),
  rule("typeform-token", "Typeform token", "tfp_", "tfp_[\\w.=-]{59}"),
  rule(
    "notion-token",
    "Notion token",
    "ntn_",
    "ntn_\\d{11}[A-Za-z0-9]{35}",
    (value) => alive(value) && /[A-Za-z]/.test(value.slice(4)),
  ),
  rule("linear-key", "Linear API key", "lin_api_", "lin_api_[A-Za-z0-9]{40}"),
  rule("airtable-token", "Airtable token", "pat", "pat[A-Za-z0-9]{14}\\.[a-f0-9]{64}"),
  rule("contentful-token", "Contentful token", "cfpat-", "CFPAT-[\\w-]{43}"),
  rule("figma-token", "Figma token", "figd_", "figd_[\\w-]{40,}"),
  rule("readme-key", "ReadMe API key", "rdme_", "rdme_[a-z0-9]{70}"),
  rule("dynatrace-token", "Dynatrace token", "dt0c01.", "dt0c01\\.[A-Za-z0-9]{24}\\.[A-Za-z0-9]{64}"),
  rule(
    "grafana-token",
    "Grafana token",
    ["glc_", "glsa_", "eyjrijoi"],
    "(?:glc_[A-Za-z0-9+/]{32,400}={0,3}|glsa_[A-Za-z0-9]{32}_[A-Fa-f0-9]{8}|eyJrIjoi[A-Za-z0-9+/]{70,400}={0,3})",
  ),
  rule(
    "sentry-token",
    "Sentry token",
    ["sntrys_", "sntryu_"],
    "(?:sntrys_eyJpYXQiO[A-Za-z0-9+/=_-]{60,}|sntryu_[a-f0-9]{64})",
  ),
  rule(
    "new-relic-key",
    "New Relic key",
    ["nrak-", "nrii-", "nrjs-"],
    "(?:NRAK-[A-Za-z0-9]{27}|NRII-[A-Za-z0-9-]{32}|NRJS-[a-f0-9]{19})",
  ),
  rule("posthog-key", "PostHog personal key", "phx_", "phx_[A-Za-z0-9]{40,}"),
  rule(
    "facebook-token",
    "Facebook token",
    ["eaac", "eaam", "|", "%"],
    "(?:EAA[MC][A-Za-z0-9]{100,}|\\d{15,16}(?:\\||%)[\\w-]{27,40})",
  ),
  rule(
    "twitter-bearer",
    "X bearer token",
    "aaaaaaaaaaaaaaaaaaaaaa",
    "A{22}[A-Za-z0-9%]{80,100}",
    (value) => entropy(value.slice(22)) > 4,
  ),
  rule(
    "authress-key",
    "Authress key",
    ".acc",
    "(?:sc|ext|scauth|authress)_[a-z0-9]{5,30}\\.[a-z0-9]{4,6}\\.acc[_-][a-z0-9-]{10,32}\\.[a-z0-9+/_=-]{30,120}",
  ),
  rule("defined-key", "Defined Networking token", "dnkey-", "dnkey-[\\w=-]{26}-[\\w=-]{52}"),
  rule("intra42-secret", "42 intranet secret", "s-s4t2", "s-s4t2(?:ud|af)-[a-f0-9]{64}"),
  rule("settlemint-token", "SettleMint token", "sm_", "sm_[aps]at_[A-Za-z0-9]{16}"),
  {
    ...rule("contribsys-key", "Sidekiq licence", "contribsys", ""),
    find: /BUNDLE_\w+__CONTRIBSYS__COM\w*["']?\s{0,3}(?:=>|:{0,3}=|[?.]=|:|,|>)\s{0,8}["'`]?([a-f0-9]{8}:[a-f0-9]{8})\b/gi,
    sure: () => true,
  },
  // A JSON Web Token: a head, a body and a signature. Without a signature it proves nothing.
  {
    ...rule("json-web-token", "JSON Web Token", "eyj", ""),
    find: /(?<![A-Za-z0-9])eyJ[A-Za-z0-9_-]{14,}\.(?:eyJ|ey)[A-Za-z0-9_/\\-]{14,}\.[A-Za-z0-9_/\\-]{10,}={0,2}/g,
  },
  {
    ...rule("json-web-token-base64", "JSON Web Token in Base64", "zx", ""),
    find: /(?<![A-Za-z0-9])ZXlK[A-Za-z0-9+/_\r\n-]{60,}={0,3}/g,
    sure: () => true,
  },
];
