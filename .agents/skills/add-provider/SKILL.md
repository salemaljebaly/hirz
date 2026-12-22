---
name: add-provider
description: Use when connecting to another service: a sync, a rotation, dynamic credentials, a certificate authority or an identity provider.
---

# Connect another service

- Read the service's current documentation. Never write an endpoint, a limit or a
  field from memory.
- Every request goes out through the guarded client, which refuses private
  addresses and follows no redirects to other hosts.
- Three outcomes: done, refused, unknown. A timeout after sending is unknown: read
  the state of the other side before trying again.
- Never print an answer of the service into a log or an error: it may hold a value.
- Test against a real server when one can run here, else against a small server
  that behaves as the documentation says. Write in the feature list which of the
  two it was; only a real account proves the rest.
