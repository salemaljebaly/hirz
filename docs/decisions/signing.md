# Signing with the tools that people have

**What we chose.** `jarsigner`, `osslsigncode`, `cosign`, GnuPG and `signtool` make
the signed file, and the key stays on the server. Each of them gets a small door in
the form that it knows: a PKCS #11 module, a provider for Windows, a program for
Git. We do not write signed files ourselves, except for one format.

**The exception is OpenPGP.** GnuPG can use a key from outside only through a smart
card, and packages for Linux need nothing but a signature. So `hirz` writes the
public key and the signature of version 4 as RFC 9580 describes them. It reads
nothing that others wrote, and GnuPG and `rpm` check in the tests what it writes.

**The modules are Rust.** They are loaded into programs of others, such as Java, so
they have to be small and may not bring a runtime. They hold no address and no
token. They start `hirz sign serve` and ask it, over two pipes, so there is one
sign-in and one place that speaks to the server. They are inside the command line,
which writes them out when somebody asks for one.

**The key asks, not the tool.** Whether somebody has to say yes first is a rule of the
key. The server looks at it for each signature, in the one place that signs, so no
tool and no right goes around it. A yes is for a number of signatures and some
hours. Two signatures at the same moment can not both take the last one.

**What the yes does not say.** The server gets the hash of a file and not the file.
It can not know that the file is the one that was talked about. Everything that was
signed is in the log with its hash, so it can be compared later.

**A key that asks stays here.** It can not be one that may leave, or one that a
database holds over KMIP, because a copy would sign without asking.

**Turned down.** Sending the file to the server to be signed: it is large, and the
server would have to understand every format. A module that speaks to the server
itself: it would need its own sign-in, its own TLS and its own rules for proxies.
