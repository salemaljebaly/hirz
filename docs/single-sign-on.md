# Sign in with your own system

People of your organisation sign in through the system that you have already: Okta, Entra ID, Google Workspace, Keycloak or any other that speaks OpenID Connect, SAML or LDAP.

## Connect it

1. In the settings of the organisation open **Signing in** and connect the system. The page shows the addresses that the other side asks for.
2. Add your email domain. You get a TXT record. Put it where your DNS is managed, and press **Look now**.
3. Try it in another browser: type your email address, and you are sent to your system.

A new person who comes in this way becomes a member with the role you chose.

When it works, switch on **Single sign-on only** for the domain. Passwords no longer work for it. You get recovery codes for the owners first: keep them somewhere else, because they are the way in when your system is down.

## People and groups

A directory tells Hirz who works here, so nobody has to be removed by hand:

- **SCIM**: Okta, Entra ID, JumpCloud and others send their changes. Make a directory, and give its address and token to the other side.
- **GitHub**: the teams of an organisation at GitHub become groups here.

Groups get [access](access.md) like people do. When somebody leaves over there, their access and their tokens end here.

## On a server of your own

Buttons for Google and GitHub appear when the server has `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, or `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET`.

These ways were tested with Keycloak-like servers and an LDAP server in our tests, not yet with each product named here.
