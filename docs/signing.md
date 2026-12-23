# Sign software

Whoever installs your program sees that it comes from you and that nobody changed it. The key that signs stays on this server. The tool on your computer or in your build gets only the signature.

1. In the project open **Encryption keys** and make a key for signing. Choose **Programs, jars and images**.
2. In the menu of the key choose **Sign software**. Say what you sign, and make the certificate there.
3. Run the command that you see, on a computer that has [`hirz`](command-line.md) and is signed in.

## What you can sign

| What                               | Command         | It uses                                            | Certificate |
| ---------------------------------- | --------------- | -------------------------------------------------- | ----------- |
| A jar for Java                     | `hirz sign jar` | `jarsigner`, which comes with Java                 | yes         |
| A program or installer for Windows | `hirz sign exe` | `osslsigncode`, or `signtool` on Windows           | yes         |
| A container image or a file        | `cosign`        | [cosign](keys.md#container-images)                 | no          |
| Commits and tags in Git            | `git`           | `hirz-gpg`, which comes with `hirz`                | no          |
| Packages for Linux                 | `rpmsign`       | `hirz-gpg`                                         | no          |
| Anything else                      | your tool       | a module for PKCS #11, or our provider for Windows | depends     |

`hirz sign` lists the keys that you may sign with.

## Whose signature it is

A certificate says to others who has signed. There are two ways to get one:

- **For computers of your own.** Your [own authority](certificates.md) makes it with one click, and it renews itself. Computers accept it when they trust that authority.
- **For everybody.** Windows and Java trust only public authorities, and those check who you are. In **Sign software** choose **It is for everybody**, send them the request, and bring the certificate in under **Certificates**. It finds its key by itself.

A signature is good only as long as the certificate, unless a time server says that it was made before the end. Your authority tells you the address of theirs.

## Java

```sh
hirz sign jar shop.jar releases --timestamp http://timestamp.example.com
jarsigner -verify shop.jar
```

Options for `jarsigner` go to the end, behind `--`.

## Windows

```sh
hirz sign exe setup.exe releases --timestamp http://timestamp.example.com
```

It signs `.exe`, `.dll`, `.msi`, `.cab` and scripts for PowerShell. On Linux and macOS install `osslsigncode` first.

On Windows the command starts `signtool`, which finds the key in our key storage provider. Install the provider once, in a terminal of an administrator:

```powershell
Copy-Item (hirz sign module windows) C:\Windows\System32
regsvr32 /s hirz_ksp.dll
```

Then every program that signs with a key by its name can use it: the provider is `Hirz Key Storage Provider`, and the name is the one of the key. We have tested the provider under Wine, but not yet on Windows itself.

## Git

```sh
git config gpg.program hirz-gpg
git config user.signingkey hirz://shop/releases
git config commit.gpgsign true
```

`shop` is the project. Every commit is signed from now on, and `git tag -s` signs a tag. `hirz-gpg` signs with your key and hands everything else to the real `gpg`.

Others need the public key. Add this file to your account at GitHub or GitLab, or give it to whoever checks:

```sh
hirz sign gpg-key releases --owner "Shop <releases@example.com>" > releases.asc
```

A new version of the key is a new key for them, so give them the new file as well.

## Packages for Linux

```sh
rpmsign --define "_openpgp_sign gpg" --define "__gpg $(command -v hirz-gpg)" \
  --key-id hirz://shop/releases --addsign shop.rpm
```

For Debian sign the list of the repository: `hirz-gpg -u hirz://shop/releases --clearsign -o InRelease Release`.

## Another tool

`hirz sign module` prints the path of a module for PKCS #11. A tool that asks for a "library", a "module" or an "HSM" can load it. Any PIN works, because the module signs in as `hirz` does.

```sh
pkcs11-tool --module "$(hirz sign module)" --list-objects
```

The module shows each key together with its certificate, under the name of the key. It starts `hirz` to reach the server. Set `HIRZ_CLI` to its path when it is not in the `PATH`.

## Somebody says yes first

Turn on **Somebody has to say yes first** for a key, and choose who. From then on nobody signs with it alone, in no tool and not with the API either. Ask before you sign:

```sh
hirz sign ask releases --reason "Version 2.4" --wait
```

Whoever decides sees your reason under **Requests**. After the yes you have 8 hours for one signature. Ask for more with `--signatures` and `--hours`: a jar and an installer are two signatures.

- The yes is for you and nobody else can use it.
- **Sign software** shows who may sign right now. Take a yes back there.
- Such a key can never leave this server.

## In a build

Give the job a [machine](ci.md) that may sign with this key and do nothing else: the rights **See encryption keys** and **Sign with a key**, for the name of the key. The job signs in with the token that it gets from its system, so there is no key and no password in it.

The audit log keeps the hash of everything that was signed, who did it, and which yes it used. When somebody shows you a file with your signature, look for its hash there.
