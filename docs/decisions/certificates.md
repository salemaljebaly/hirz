# Certificates

**One place issues.** Every way to a certificate ends in one function that holds the
wish against the rule and against the certificates of the whole chain. A new way in
cannot forget a check, and a test looks for a second place that signs.

**Two authorities from the start.** The root signs only the authority below it. When
the key of the lower one is lost, the root replaces it and no computer has to learn
to trust anything new.

**Limits are in the certificate.** Names that an authority may sign for are written
into it as name constraints, critical ones. Programs elsewhere check them, so a
stolen authority is no use outside them, and we cannot loosen them in secret.

**Only the names of a request count.** Whoever sends a request can write anything
into it, such as the name of a bank. We take the key, prove that the sender has it,
and look at the names. The rest is left out.

**A certificate stays one thing.** Renewing makes a new version with a new key. What
points at the certificate keeps pointing at it.

**Revoking: both ways, short answers.** OCSP answers are signed when they are asked
for and are good for ten minutes. Lists are good for two days and are written again
after one, and at once after each revocation. Both are public, plain HTTP and
signed, as RFC 5280 and RFC 6960 want it.

**We build and read certificates with a library and sign with the runtime.** The
structures come from `@peculiar/asn1-*`, which holds nothing but the schemas of the
standards. Signing and checking is done by BoringSSL. OpenSSL and zlint read
everything in our tests.

**PKCS #12 for Windows and Java.** A file with a password is encrypted with
AES-256-CBC and a key from PBKDF2 with HMAC-SHA-256 and 200,000 rounds, and has a
code over all of it. That is the strongest that Windows and Java both read. The old
RC2 and 3DES forms are not offered. The password is not kept.

**Turned down.** SHA-1, RSA below 2048 bits, authorities whose key can be
downloaded, and certificates that are good for longer than the one who signs.

**We would change it** when programs in use read certificates with ML-DSA.
