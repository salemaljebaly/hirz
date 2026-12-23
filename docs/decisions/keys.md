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

**KMIP is a door of its own.** Databases come in over TLS with a certificate that
this server has signed, and never with a password. The certificate is looked up for
every message, so taking a client away works at once. The authority that signs is
one for the server, sealed under the root key. We wrote the protocol ourselves: no
library for it is maintained, and we need a small part. What a client sends is read
with limits for its length and its depth before anything else.

**Their keys may leave.** A database encrypts with the key itself, so it has to
get it. Such a key is given to its own client only, and to people with the right to
take a key out. It has one version, because the database keeps one id for each key.

**The nonce is ours.** Over KMIP a client could choose the nonce of GCM. The same one
twice gives the key away, so we refuse it.

**Turned down.** Our own algorithms, or old ones for those who still need them:
RSA below 2048 bits, PKCS #1 v1.5 for encrypting, ECB, CBC without a code,
SHA-1. Keys that become exportable later, because then "it never left" is not true.
