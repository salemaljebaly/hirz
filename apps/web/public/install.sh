#!/bin/sh
# Installs the command line of Hirz into ~/.hirz/bin.
#
#   curl -fsSL https://hirz.example.com/install.sh | sh
#
# HIRZ_VERSION takes a certain version, HIRZ_BIN another folder, and
# HIRZ_DOWNLOADS another place to download from, such as one in your own network.
set -eu

fail() { echo "hirz: $1" >&2; exit 1; }

case "$(uname -s)" in
  Linux) os=linux ;;
  Darwin) os=darwin ;;
  *) fail "there is no program for $(uname -s) here" ;;
esac
case "$(uname -m)" in
  x86_64 | amd64) arch=x64 ;;
  aarch64 | arm64) arch=arm64 ;;
  *) fail "there is no program for $(uname -m) here" ;;
esac
libc=
if [ "$os" = linux ] && ls /lib/ld-musl-* > /dev/null 2>&1; then libc=-musl; fi
file="hirz-$os-$arch$libc"

releases=https://github.com/salemaljebaly/hirz/releases
if [ -n "${HIRZ_VERSION:-}" ]; then from="$releases/download/v${HIRZ_VERSION#v}"; else from="$releases/latest/download"; fi
from="${HIRZ_DOWNLOADS:-$from}"
bin="${HIRZ_BIN:-$HOME/.hirz/bin}"

folder=$(mktemp -d)
trap 'rm -rf "$folder"' EXIT
get() {
  if command -v curl > /dev/null; then curl -fsSL "$1" -o "$2"
  elif command -v wget > /dev/null; then wget -q "$1" -O "$2"
  else fail "curl or wget is needed"; fi
}
get "$from/$file" "$folder/hirz" || fail "$from/$file cannot be downloaded"
get "$from/SHA256SUMS" "$folder/sums" || fail "$from/SHA256SUMS cannot be downloaded"

wanted=$(awk -v file="$file" '$2 == file || $2 == "*" file { print $1 }' "$folder/sums")
if command -v sha256sum > /dev/null; then found=$(sha256sum "$folder/hirz"); else found=$(shasum -a 256 "$folder/hirz"); fi
[ -n "$wanted" ] && [ "$wanted" = "${found%% *}" ] || fail "the download is not the file that was published"

mkdir -p "$bin"
chmod 755 "$folder/hirz"
# Moved over the old one in one step, so a program that uses it keeps running.
cp "$folder/hirz" "$bin/.hirz.new"
mv -f "$bin/.hirz.new" "$bin/hirz"
# cosign looks for the first name when it signs with a key of ours. Git and rpm take the second one in place of gpg.
ln -sf hirz "$bin/sigstore-kms-hirz"
ln -sf hirz "$bin/hirz-gpg"
echo "hirz is in $bin"
case ":$PATH:" in *":$bin:"*) ;; *) echo "Add it to your path: export PATH=\"$bin:\$PATH\"" ;; esac
