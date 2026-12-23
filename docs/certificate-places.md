# Send certificates to where they are used

A renewed certificate helps only when the load balancer has it. Say once where a certificate goes. Every renewal follows by itself.

1. In the project open **Certificates**, choose one, and press **Send it somewhere**.
2. Choose the place and connect your account or your server there.
3. Say what shows it, such as a listener, a profile or a folder.
4. Under **Where visitors see it** write a name and a port. The old one then stays until the new one is really shown there.

When there is another certificate at the place already, you see which one, and it is replaced only when you say so.

The same from a terminal. The first two commands show the ids of your certificate and your connection:

```sh
hirz call certificates.list search=shop.example.com
hirz call connections.usable
hirz call certificateDeliveries.create certificate=CERTIFICATE kind=linux-server \
  connection=CONNECTION address=shop.example.com:443 \
  'settings={"folder":"/etc/nginx/tls","sudo":true,"after":"systemctl reload nginx"}'
hirz call certificateDeliveries.list
```

Who does this needs the right to get private keys, because the key goes along.

## Which places there are

| Place                                 | What it needs                                                  | What happens to the old one                         |
| ------------------------------------- | -------------------------------------------------------------- | --------------------------------------------------- |
| AWS Certificate Manager               | A connection to AWS                                            | The new one takes its number, in one step           |
| AWS load balancer                     | A connection to AWS, and the listener                          | Deleted after the listener shows the new one        |
| AWS Secrets Manager                   | A connection to AWS                                            | Stays as the version before                         |
| Azure Key Vault                       | A connection to Azure                                          | Stays as the version before                         |
| Chef                                  | A connection to Chef, and a data bag                           | Overwritten, other fields stay                      |
| Cloudflare                            | A connection to Cloudflare, and a zone from a Business plan on | Cloudflare shows it until the new one is active     |
| F5 BIG-IP                             | A user with the role of an administrator                       | Deleted after the profile shows the new one         |
| Google Certificate Manager            | A connection to Google Cloud                                   | Overwritten in one step                             |
| Imperva                               | An API key and the number of the website                       | Overwritten in one step                             |
| Kemp LoadMaster                       | An API key                                                     | Deleted after the virtual service shows the new one |
| Linux server                          | A connection over SSH                                          | Kept beside the new files until your command worked |
| NetScaler                             | A user who may change certificates                             | Deleted after the virtual server shows the new one  |
| Nutanix Prism Central                 | An API key, or a user                                          | Overwritten in one step                             |
| Palo Alto Networks                    | An administrator of its own, on a firewall or Panorama         | Overwritten under the same name                     |
| Palo Alto Networks, SSL/TLS profile   | The same, and the profile                                      | Deleted after the profile shows the new one         |
| Certificate store of Windows, and IIS | A connection over WinRM                                        | Deleted after the website uses the new one          |
| Files on a Windows server             | A connection over WinRM                                        | Kept beside the new files until your command worked |

The Linux server was tested with a real nginx over SSH. The three places at AWS were tested against an emulator, Windows with its real scripts but without a real Windows, and all others against stand-ins that behave as their documentation says. None of them was tried with a real account yet.

## What you can count on

- **There is always a certificate.** The new one is laid beside the old one, then it is used, then the server looks whether it is. Only after that the old one goes. Where a service has room for only one, it changes in one step.
- **Only what came from here is deleted.** A certificate that somebody else has put there stays, also after it was replaced.
- **A lost answer is not a failure.** The server looks what is there and goes on. Nothing is sent twice.
- **A revoked certificate is not sent.** What is at the place stays until there is a new one, so revoke and renew belong together.
- **Stop** leaves what is there. Nothing follows any more.

Every six hours the server looks whether its certificate is still there. If somebody has put another one there, it says so and touches nothing. **Send again** puts yours back.

## When it does not arrive

A place that does not answer is tried again, more and more seldom, at most once an hour. The page of the certificate says what the place has answered. The administrators of the project hear about it once, and once more when it works again. A program of yours can hear it too, with the events `certificate.delivered`, `delivery.failed` and `delivery.recovered`.

## A Linux server

**Files** says how they are laid down:

| Choice                              | Files                                    | For                    |
| ----------------------------------- | ---------------------------------------- | ---------------------- |
| Certificate with its chain, and key | `shop.crt`, `shop.key`                   | nginx, Apache, Postfix |
| Everything apart                    | `shop.crt`, `shop.chain.crt`, `shop.key` | Old Apache             |
| One `.pem` with everything          | `shop.pem`                               | HAProxy                |
| One `.pfx` with a password          | `shop.pfx`                               | Java, Tomcat           |

**Then run** is the command that makes the program take the new certificate, such as `systemctl reload nginx`. When it fails, the old files come back and it runs once more, so the server goes on with what it had. **First run** can stop everything before a file is written.

The user of the connection needs the right to write in the folder. With **Use sudo** it has to be allowed to use `sudo` without a password. Only the owner may read the key, unless you choose other rights.

If the server cannot be reached from here, connect it through a [gateway](gateways.md), or let the [agent](certificates.md#on-a-server) on the server fetch the certificate.

## Appliances

- **F5 BIG-IP.** A profile has room for one RSA and one ECDSA certificate. Only the one with the same kind of key is replaced.
- **NetScaler.** The certificates of the authorities are linked once and stay there for all others.
- **Palo Alto Networks.** Only the changes of the user of the connection are committed. Give it an administrator that nobody else uses. With Panorama, choose the template, and the change is sent on to the firewalls.
- **Kemp LoadMaster.** Turn on its API first, under **Certificates & Security**, **Remote Access**.
