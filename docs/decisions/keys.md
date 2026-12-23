# Keys that others encrypt with

**What we chose.** Each version of a key is sealed like a secret, with the key of
its project, and its own id and version are authenticated. It is opened in memory
for one request. Encrypting, signing and checking are done by the cryptography of
the runtime (BoringSSL), ML-KEM and ML-DSA too. It has no secp256k1, so
`@noble/curves` does that one.

**What an encrypted text looks like.** `hirz:<version>:<base64>`. The version is
in it, so a new version never breaks an old text. The context is authenticated
and is not in the text.

**A random nonce, and a limit.** AES-GCM and ChaCha20-Poly1305 use a random nonce of
96 bits, which is safe for 2^32 texts under one key. Uses are counted, and at
2^31 a new version is made by itself.

**One use for each key.** A key that signs does not encrypt. One key for two
algorithms has broken systems before.

**What does not fit is one answer.** A wrong context, a wrong key and a changed text
get the same sentence, so nobody learns anything by trying.

**Turned down.** Our own algorithms, or old ones for those who still need them:
RSA below 2048 bits, PKCS #1 v1.5 for encrypting, ECB, CBC without a code,
SHA-1. Keys that become exportable later, because then "it never left" is not true.
