# تحقق من إصدار

كل ملف في الإصدار وكل صورة موقّعان من عملية البناء (workflow) التي صنعتهما. لا يوجد مفتاح يحتفظ به أحد: يشهد GitHub أي workflow يعمل ومن أي مستودع، ويكتب [Sigstore](https://www.sigstore.dev) ذلك في سجل عام.

## تحقق من ملف

تحتاج إلى [cosign](https://docs.sigstore.dev/cosign/system_config/installation/) 3. نزّل الملف و`hirz.sigstore.json` من الإصدار نفسه. والمثال هنا للأمر الذي يضع Hirz على خادم:

```sh
releases=https://github.com/salemaljebaly/hirz/releases/latest/download
curl -fsSLO "$releases/install.sh" -fsSLO "$releases/hirz.sigstore.json"
COSIGN_MAX_ATTACHMENT_SIZE=1GB cosign verify-blob-attestation install.sh --bundle hirz.sigstore.json \
  --type https://slsa.dev/provenance/v1 \
  --certificate-identity-regexp '^https://github\.com/salemaljebaly/hirz/\.github/workflows/release\.yml@refs/tags/v' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

تعني `Verified OK` أن هذا الـ workflow بنى الملف من وسم في هذا المستودع، وأن أحدًا لم يغيّره بعدها. ويصلح الأمر نفسه لكل ملف آخر، وتوقيع واحد يشملها جميعًا. والكلمة الأولى فيه لأجل أكبر الملفات: بدونها لا يقرأ cosign أكثر من 128 ميغابايت.

يذكر `install.sh` الأجزاء الأخرى ببصماتها: الملفات التي يحمّلها، وداخلها كل صورة ببصمتها (digest). فمن تحقق من هذا الملف وحده تحقق من كل ما سيعمل. وكذلك تفعل مخططات Helm.

## تحقق من صورة

```sh
cosign verify ghcr.io/salemaljebaly/hirz/server:0.1.0 \
  --certificate-identity-regexp '^https://github\.com/salemaljebaly/hirz/\.github/workflows/release\.yml@refs/tags/v' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

التوقيع بجانب الصورة، حيث تبحث عنه أدوات التحكم بالدخول (admission controllers) في Kubernetes.

## انظر ما في الداخل

| الملف                | ما يقوله                                                          |
| -------------------- | ----------------------------------------------------------------- |
| `hirz.cdx.json`      | كل حزمة في البرامج وفي الصور التي بُنيت عليها، بصيغة CycloneDX 1.6 |
| `hirz.sigstore.json` | التوقيع، ومن أي commit وبأي workflow صُنع                          |
| `images.json`        | بصمة كل صورة                                                      |
| `SHA256SUMS`         | بصمة كل ملف                                                       |

## ابنِه بنفسك

يعطي الـ commit نفسه البايتات نفسها، على أي جهاز. تحتاج إلى Docker و[Bun](https://bun.sh) بالإصدار المذكور في `package.json` و[rustup](https://rustup.rs) و[uv](https://docs.astral.sh/uv/) ونحو 15 غيغابايت من المساحة:

```sh
git clone --branch v0.1.0 https://github.com/salemaljebaly/hirz && cd hirz
bun install --frozen-lockfile
docker run --rm --privileged tonistiigi/binfmt --install arm64
docker buildx create --use --driver docker-container
bun run release
```

قارن بما نُشر. لا يُطبع شيء إذا كان متطابقًا:

```sh
curl -fsSL https://github.com/salemaljebaly/hirz/releases/download/v0.1.0/SHA256SUMS | diff - dist/release/SHA256SUMS
```

وتشمل البصمات الملف `images.json`، فهذه المقارنة تشمل الصور أيضًا.
