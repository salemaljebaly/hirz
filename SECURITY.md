# Security

## Report a hole

Do not open an issue. Use **Report a vulnerability** on the [Security page](https://github.com/salemaljebaly/hirz/security/advisories/new) of the repository, which only we can read. Write what somebody could do, and how you got there.

You get an answer within three days. We tell you what we found, fix it in the newest version, publish an advisory and name you in it if you like.

Try things on a server of your own. `docker compose up -d --wait` starts one in a minute.

## Which versions get fixes

The newest one. `hirz-server update` brings a server there, and every value stays.

## What was looked at

[The review](docs/security-review.md) says what was read, what was found and fixed, and what is still open. [How a value is encrypted](docs/decisions/encryption.md) says which key opens what. [Check a release](docs/releases.md) says how to see that a file is ours.
