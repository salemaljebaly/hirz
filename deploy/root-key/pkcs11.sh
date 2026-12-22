#!/bin/sh
# Keeps the root key inside a hardware module that speaks PKCS#11.
#
#   HIRZ_ROOT_KEY_SERVICE=exec:/etc/hirz/pkcs11.sh
#   PKCS11_MODULE=/usr/lib/softhsm/libsofthsm2.so
#   PKCS11_TOKEN=hirz          the label of the token
#   PKCS11_KEY=01              the id of an AES-256 key made with
#                              pkcs11-tool --keygen --key-type AES:32 --id 01 --label hirz-root --sensitive
#   PKCS11_PIN_FILE=/run/secrets/pin
#
# It gets base64 on standard input and answers with base64.
set -eu
umask 077
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
hex() { od -An -v -tx1 | tr -d ' \n'; }
tool() {
  PIN=$(cat "$PKCS11_PIN_FILE") pkcs11-tool --module "$PKCS11_MODULE" --token-label "$PKCS11_TOKEN" --login --pin env:PIN \
    --id "$PKCS11_KEY" --mechanism AES-CBC-PAD "$@" >/dev/null 2>"$work/problem" || { cat "$work/problem" >&2; exit 1; }
}
base64 -d >"$work/in"
case "$1" in
wrap)
  head -c 16 /dev/urandom >"$work/iv"
  tool --encrypt --iv "$(hex <"$work/iv")" --input-file "$work/in" --output-file "$work/out"
  cat "$work/iv" "$work/out" | base64 -w 0
  ;;
unwrap)
  tail -c +17 "$work/in" >"$work/body"
  tool --decrypt --iv "$(head -c 16 "$work/in" | hex)" --input-file "$work/body" --output-file "$work/out"
  base64 -w 0 "$work/out"
  ;;
*) exit 2 ;;
esac
