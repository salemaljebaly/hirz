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

**Programs ask at one door each.** ACME, EST, SCEP and Windows have their own way of
asking, and all of them hand the wish to the same function. Each program has an
address and a secret of its own, so one that was lost is cut off alone.

**A key in place of a proof.** Public authorities look whether a name leads to the
program, because they know nobody. Here somebody made a key for the program and chose
its names. The proof can be added, and without a key it cannot be left out.

**Who renews has to be the same machine.** The last certificate, or the key in it,
renews without a password and without another yes, and only for the same names. The
password alone does not get past a rule that needs a yes.

**A certificate that is sent somewhere changes in a fixed order.** Lay the new one
down, use it, look whether it is used, take the old one away. Every place is written
as those four steps, so none can delete first. What a place answers is a hint, and
what it shows afterwards decides. We delete only what we have put there ourselves.

**A private key for Palo Alto Networks is locked for the way.** Its API takes a key
only with a password. The runtime writes it as PKCS #8 with AES-256-CBC, and the
password is 144 random bits that are used once and forgotten. The connection itself
is what protects the key.

**Envelopes for SCEP.** The protocol locks a message with RSA (PKCS #1 v1.5) and
AES-CBC, and there is no other way to speak it. Each program has an RSA key only for
this, which signs no certificate. A wrong padding is not told apart from a wrong
content: we go on with a random key, and the answer is the same words. Nothing else
in the product is encrypted this way.

**Other authorities get orders, never calls.** A certificate from outside costs
money or counts against a limit, and an answer can get lost. So the wish and its key
are stored first, together with the moment when we were about to ask. After a lost
answer we look there for the order before anything else is sent. Where a service
cannot tell, the order stops and a person decides. A revocation counts here at once,
and is told to the service until it has heard.

**Turned down.** For SCEP: DES, 3DES, MD5 and SHA-1, though old devices know nothing
else. In general: SHA-1, RSA below 2048 bits, authorities whose key can be
downloaded, and certificates that are good for longer than the one who signs.

**We would change it** when programs in use read certificates with ML-DSA.
