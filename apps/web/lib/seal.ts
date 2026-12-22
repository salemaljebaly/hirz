/**
 * Links that share a secret are encrypted here, in the browser. The key goes
 * after the `#`, which browsers never send, so the server cannot read them.
 */
const encode = (bytes: Uint8Array) =>
  btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(""))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
const decode = (text: string) =>
  Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
const keyFrom = (text: string, use: "encrypt" | "decrypt") =>
  crypto.subtle.importKey("raw", decode(text), "AES-GCM", false, [use]);

export const newLinkKey = () => encode(crypto.getRandomValues(new Uint8Array(32)));

export async function sealForLink(text: string, key: string) {
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: nonce },
    await keyFrom(key, "encrypt"),
    new TextEncoder().encode(text),
  );
  return encode(new Uint8Array([...nonce, ...new Uint8Array(sealed)]));
}
export async function openFromLink(content: string, key: string) {
  const bytes = decode(content);
  const text = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: bytes.slice(0, 12) },
    await keyFrom(key, "decrypt"),
    bytes.slice(12),
  );
  return new TextDecoder().decode(text);
}
