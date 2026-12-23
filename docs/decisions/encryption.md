# How a value is encrypted

**Format 1.** One byte for the format, four for the key version, 32 of salt, the
AES-256-GCM ciphertext, 16 of tag. HKDF-SHA-256 makes the key and the nonce of
this one value from the project key and the salt. The header and the place of the
value (organisation, project, environment, secret, version) are authenticated.

**Why a derived key per value.** With one key and random 96-bit nonces, AES-GCM
has to stop long before a busy project would. A fresh key per value removes that
limit, and a repeated nonce can no longer meet the same key.

**Why the place is authenticated.** Somebody who can write to the database but has
no key could otherwise copy the value of one secret over another.

**Keys.** The root key wraps one key per organisation, which wraps the keys of its
projects. The root key is outside the database: in the environment, in a file, or
in a key service. The database alone opens nothing.

**In memory.** What a server keeps for a moment to answer faster is sealed the same
way, with a key that only this process has.

**Turned down.** One key for the whole server, because one leak is then
everything. Encrypting in the browser only, because machines, syncs and rotations
need the value on the server.

**We would change it** when AES-256-GCM or HKDF weakens. A new format gets a new
number, and format 1 stays readable.
