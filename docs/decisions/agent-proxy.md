# An agent gets a proxy, not a credential

An agent reads text from strangers and can be talked into anything. So we do not
ask it to be careful with a key. It never has one: a proxy puts the credential
into the request on the way out, and covers the value in what comes back.

**Its own certificate authority.** To put something into an encrypted request, the
proxy has to end the encryption. It makes an authority of its own (ECDSA P-256,
through the crypto of the platform) and a certificate for each host. The private
key stays in the folder of the proxy, and only the agent's own programs are told
to trust it, never the machine. Towards the service the proxy checks the real
certificate as any program does.

**Three kinds of secrets.** The token of an agent opens the proxy and nothing
else. The key of a session opens the credentials of that session, and only
`hirz with` holds it. The token of a proxy opens the credentials of every session
that runs. An agent sees only the first.

**What holds it back.**

- In a container the network has no other way out. This is the case that we test
  with a hostile program.
- On one computer, under one user, nothing does. There the proxy prevents
  accidents only, and the documentation says so.

**Rules are checked at the proxy, state at the server.** The proxy asks every
second what changed. When it cannot reach the server for a minute, it refuses
everything: a stop that nobody can hear must not be ignored.

**What it cannot do.** It covers a value as it is, in base64, hex, URL and JSON
form. A service that changes the value in another way can still show it, and one
that hands out new credentials hands them to the agent. Paths and approvals are
for that.

**Turned down.** Fake values that are swapped on the way, because then every
request has to be searched and the agent can send the fake one anywhere. A file
with short-lived keys, because an hour is enough to copy one.

**We would change it** when services accept a credential that is bound to one
program, so that a copy is worth nothing.
