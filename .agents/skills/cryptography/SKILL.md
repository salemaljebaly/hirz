---
name: cryptography
description: Use when touching encryption, keys, tokens, signatures or anything random.
---

# Cryptography

- Everything goes through `packages/crypto`. No other package builds a cipher.
- A sealed value carries its format, its key version, its salt and its place. The
  place is authenticated: a value moved to another row does not open.
- Keys go root, organisation, project. The root key never enters the database.
- Tokens are stored as a hash. Comparisons take the same time for every input.
- Random numbers come from the system, never from `Math.random`.
- A new format gets a new number, and the old one stays readable for ever.
- Tests need published vectors, flipped bits, and a value from another place.
- A new construction needs a page in `docs/decisions` and the owner's yes.

```bash
bun test packages/crypto
```
