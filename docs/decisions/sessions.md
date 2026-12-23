# Sessions go through the server, and a person never gets the credential

A person who opens a server or a database gets a connection, not a password.
The server of Hirz signs in, stands in the middle, and writes down what passes.

**In the middle, not beside.** Handing out a short-lived password would be less
work, and dynamic secrets do that. But then nobody sees what is done with it,
and nobody can stop it at once. So the bytes pass through here, and a session
that cannot be recorded any more ends.

**The protocols end here.** For each database the server speaks just enough of
its protocol to sign in on both sides and to read the commands. What it does not
understand it refuses. A rule that a protocol could slip past would be worse
than none, so commands in a terminal are only written down: a server reads
single keys, and nobody can say for certain what they become.

**One door for browsers and programs.** Both come through one web socket with a
token that opens one session and nothing else. The program on a person's
computer opens a port on 127.0.0.1. Other programs of the same computer can use
it while the session runs. We say so instead of asking every database program
for a second password that many of them cannot send.

**A screen is read in a sandbox.** The picture of a Windows server is decoded by
a program in Rust ([IronRDP](https://github.com/Devolutions/IronRDP)) that we
compile to WebAssembly. Each session has one in a thread of its own. It is given
the time, random numbers and the bytes of its own connection, and it has no
files and no network. So a hostile server that finds a mistake in it reaches
nothing else. The compiled file is part of the repository, because few people
have the tools to make it. `bun tools/native.ts screen --check` proves that it is
what the source gives.

**What that costs.** NTLM only, because Kerberos needs a road to the domain that
the sandbox does not have. We always ask for network level authentication, so
the certificate of a Windows server, which is usually its own, is bound to the
password check and cannot be swapped on the way.

**Recordings** are cut into pieces of half a second, packed, and sealed with the
key of the project like every other value.

**Turned down.** [Guacamole](https://guacamole.apache.org) for screens: a second
server in another language beside ours, which everybody who runs Hirz would have
to run too. Recording on the person's computer: whoever has something to hide
owns that computer.

**We would change it** when browsers can speak these protocols themselves, or
when Windows offers a sign-in that needs neither NTLM nor a road to the domain.
