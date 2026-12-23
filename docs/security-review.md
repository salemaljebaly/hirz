# The security review

Before the first release all code that a stranger, a member or an agent can reach was read again with one question: how does somebody get more than they were given?

> The people and tools that wrote the code did this review. It does not replace one by somebody else. Until an independent review has happened, do not call Hirz audited.

## What was read

| Part                     | What we looked for                                                                     |
| ------------------------ | -------------------------------------------------------------------------------------- |
| Signing in               | Getting past a second factor, joining the account of somebody else, running the server |
| Permissions and approval | Doing in two steps what is refused in one                                              |
| Organisations            | Seeing a row of another one. PostgreSQL refuses it too, whatever the code asks for     |
| Encryption               | A value under the wrong key or in the wrong place, and keys that leave their module    |
| Requests to other places | Reaching the network of the server through an address that a customer typed            |
| Databases and services   | A name that becomes part of a statement or a command                                   |
| The proxy for agents     | A value that the agent gets to see, and a request that nobody checked                  |
| The command line         | A folder, a server or a name that somebody else made                                   |
| Keys and certificates    | Signing without the yes that is needed, and a certificate for a name of somebody else  |
| Leaks                    | A repository or a call that fills the memory, and a finding that gives the secret away |
| Recorded sessions        | A session of somebody else, a command that nobody checked, and a credential on its way |
| Installing and updating  | Files that another user of the machine can change, and files that are not ours         |
| Dependencies             | Known holes, licences, and what has not been published for three days                  |

## What was found

Nothing of this was ever in a release. Every fix has a test that failed before it. The tests run with every change, most of them in [`security-review.test.ts`](https://github.com/salemaljebaly/hirz/blob/main/tests/accept/security-review.test.ts).

| Weight | What somebody could do                                                                                            |
| ------ | ----------------------------------------------------------------------------------------------------------------- |
| High   | Reach the network of the server with an IPv4 address written as IPv6                                              |
| High   | Claim the mail domain of the server for an organisation, and vouch for the person who runs it                     |
| High   | Skip a second factor by signing in through another service, or through the single sign-on of another organisation |
| High   | Read a value that a rule closes, by renaming or moving the secret, changing its tags, copying it, or rolling back |
| High   | Send a stored password to an address of one's own, by changing the address or the gateway of a connection         |
| High   | Send the token of a developer to another server, with a `.hirz.json` in a folder that they fetched                |
| High   | Start a program on Windows with the address that a server answers to `hirz login`                                 |
| Medium | Open an account that has a second factor with nothing but its mailbox                                             |
| Medium | Delete secrets that a rule protects, together with their environment                                              |
| Medium | Move a folder past an approval that is needed further down                                                        |
| Medium | Set up a rotation that writes secrets one may not write, or change where it gets them while somebody is approving |
| Medium | Approve access that one does not have                                                                             |
| Medium | Hide a second request inside the first one, or use a web socket to an MCP server, where the proxy did not look    |
| Medium | Let an agent work through a session of its person, where the rules keep agents out                                |
| Medium | Fill the memory of the server with values that refer to each other, or with a very large request                  |
| Low    | Join a session from a network that the organisation does not allow, with a token that belongs to it               |
| Low    | Get the certificate, without its key, that another device asked for                                               |
| Low    | Learn from a comparison that two values are the same                                                              |
| Low    | Change part of a statement for MySQL or ClickHouse with the name of an account                                    |
| Low    | Add a line to an exported file with a comment, or give orders to a terminal with a name                           |

No critical or high finding is open.

## What stays, and why

- **Whoever runs the server can read everything.** The server opens values to hand them out. Keep the root key with a cloud or in a hardware module when the disk alone should be worth nothing.
- **A right to write tells a little.** Whoever may write but not read learns that a guess was right when the version does not change.
- **Names are not secret.** An event, a webhook or the message of a change can name a secret whose value is closed.
- **A connection to a database without TLS** shows its password to whoever sits in between. The form says so.
- **The operator for Kubernetes may write every Secret** in the namespaces it serves. Name them with `namespaces`, and it gets no right anywhere else.
- **A statement of your own** for a dynamic secret runs with the rights of the connection. Give that connection as few as it needs.
- **`hirz-server update` trusts GitHub.** It checks the sums that `install.sh` names, and not the signature. [Check a release](releases.md) says how to do that.
- **An old esbuild** comes with the tool that writes migrations. Its hole is in a development server that we never start, and it is in no image.

[Report a hole](https://github.com/salemaljebaly/hirz/blob/main/SECURITY.md) says how to tell us about one.
