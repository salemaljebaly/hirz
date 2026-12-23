# Certificates from other authorities

Browsers trust only authorities that they know. When strangers visit your website, its certificate has to come from one of those. Connect it once, and everything else stays the same: the rules, the renewal, the alerts and `hirz cert get`.

1. In the project open **Certificates**, then **Authorities and rules**, and press **Use Let's Encrypt or another service**.
2. Choose the service and connect your account there.
3. Say who writes the proof into DNS. Choose the connection to where your names are kept, and you never think about it again.

A rule with the name of the service is made with it. Use it for your certificates:

```sh
hirz cert get www.example.com example.com --rule lets-encrypt --out tls
hirz cert renew www.example.com
```

The command waits until the authority has signed, for five minutes at most. With `--wait` you choose other seconds. If it takes longer, the order goes on without you. Run the command again later, and it takes the same order up.

## Which ones there are

| Service                               | Who trusts it           | What you need                                                      |
| ------------------------------------- | ----------------------- | ------------------------------------------------------------------ |
| Let's Encrypt                         | Every browser           | Nothing but your yes to its terms                                  |
| ZeroSSL                               | Every browser           | An API key                                                         |
| GoDaddy                               | Every browser           | An API key, your customer number, and certificates that you bought |
| DigiCert                              | Every browser, or you   | An API key of CertCentral                                          |
| Sectigo                               | Every browser, or you   | An API client of Sectigo Certificate Manager                       |
| AWS Certificate Manager               | Every browser           | A connection to AWS                                                |
| AWS Private CA                        | Only your computers     | A connection to AWS                                                |
| Google Certificate Authority Service  | Only your computers     | A connection to Google Cloud                                       |
| CyberArk Certificate Manager (Venafi) | Whoever signs behind it | An API key, an application and an issuing template                 |
| Active Directory Certificate Services | Your Windows domain     | A connection over WinRM to the computer of the authority           |
| Any other one that speaks ACME        | Whoever trusts it       | The address of its directory                                       |

Let's Encrypt and ACME were tested against the test server of Let's Encrypt, Pebble, and so were the parts of ZeroSSL and GoDaddy that speak ACME. The others were tested against stand-ins that behave as their documentation says, not yet with a real account.

## The proof in DNS

A public authority wants to see that a name is yours. It asks for a record in DNS.

- **With a connection** the record is written, and removed again after the authority has seen it. Cloudflare, AWS Route 53, Google Cloud DNS, Azure DNS and DigitalOcean can do this.
- **By hand** the page of the certificate shows what to write, and so does `hirz cert get`. Once the record is there the order goes on by itself, or at once when you press **It is there now**. Every renewal needs a new one, so this is for trying out.

If the names are kept somewhere else, send only this one name on. With this record at your provider, Cloudflare can keep the proofs for a zone that you have there:

```text
_acme-challenge.www.example.com.  CNAME  _acme-challenge.www.proofs.example.net.
```

AWS Certificate Manager keeps looking at its record, so that one stays.

## What is different from an authority of your own

- **It takes time.** Until the authority has signed, the certificate says **On its way**. Some let a person look at it first.
- **An order is never placed twice.** If the answer of the authority gets lost, the server looks there for the order before it does anything else.
- **A refusal stays refused** until somebody presses **Try again**. The [agent](agent.md) tries again after six hours, because most authorities shut out whoever asks too often.
- **Some decide themselves** how long a certificate is good for. The rule can only ask.
- **AWS Certificate Manager makes the private key** and sends it along. The others get only a request, and the key is made here.
- **Revoke** marks the certificate here at once and tells the authority. If it does not answer, it is told again until it has heard.

The page about [programs that fetch certificates themselves](certificate-programs.md) holds here too, with ACME, EST and Windows. Devices that speak SCEP need an authority whose key is here.

## Active Directory Certificate Services

Connect to the computer that the authority runs on, not to another one of the domain. Windows does not hand your sign-in on from there. The account needs the right to enrol with the template, and the right to issue and manage certificates when it should also revoke them.

This was not tried on a real Windows server yet.
