# Check a release

Every file of a release and every image is signed by the workflow that built it. There is no key that somebody keeps: GitHub says which workflow of which repository runs, and [Sigstore](https://www.sigstore.dev) writes that into a public log.

## Check a file

You need [cosign](https://docs.sigstore.dev/cosign/system_config/installation/) 3. Download the file and `hirz.sigstore.json` from the same release, here for the command that puts Hirz on a server:

```sh
releases=https://github.com/salemaljebaly/hirz/releases/latest/download
curl -fsSLO "$releases/install.sh" -fsSLO "$releases/hirz.sigstore.json"
COSIGN_MAX_ATTACHMENT_SIZE=1GB cosign verify-blob-attestation install.sh --bundle hirz.sigstore.json \
  --type https://slsa.dev/provenance/v1 \
  --certificate-identity-regexp '^https://github\.com/salemaljebaly/hirz/\.github/workflows/release\.yml@refs/tags/v' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

`Verified OK` means that this workflow built the file from a tag of this repository, and that nobody changed it since. The same command works for every other file, and one signature covers them all. The first word is there for the largest ones: without it cosign reads no more than 128 MB.

`install.sh` names the other parts by their sums: the files it loads, and in those each image by its digest. So whoever checked this one file has checked all that will run. The charts do the same.

## Check an image

```sh
cosign verify ghcr.io/salemaljebaly/hirz/server:0.1.0 \
  --certificate-identity-regexp '^https://github\.com/salemaljebaly/hirz/\.github/workflows/release\.yml@refs/tags/v' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

The signature stands beside the image, where the admission controllers of Kubernetes look for it.

## See what is inside

| File                 | What it says                                                                   |
| -------------------- | ------------------------------------------------------------------------------ |
| `hirz.cdx.json`      | Every package in the programs and the images they start from, as CycloneDX 1.6 |
| `hirz.sigstore.json` | The signature, and from which commit and by which workflow it was made         |
| `images.json`        | The digest of each image                                                       |
| `SHA256SUMS`         | The sum of each file                                                           |

## Build it yourself

The same commit gives the same bytes, on any machine. You need Docker, [Bun](https://bun.sh) in the version that `package.json` names, [rustup](https://rustup.rs), [uv](https://docs.astral.sh/uv/) and about 15 GB of space:

```sh
git clone --branch v0.1.0 https://github.com/salemaljebaly/hirz && cd hirz
bun install --frozen-lockfile
docker run --rm --privileged tonistiigi/binfmt --install arm64
docker buildx create --use --driver docker-container
bun run release
```

Compare with what was published. Nothing is said when it is the same:

```sh
curl -fsSL https://github.com/salemaljebaly/hirz/releases/download/v0.1.0/SHA256SUMS | diff - dist/release/SHA256SUMS
```

The sums include `images.json`, so this compares the images too.
