# Run it on a server

For a server with Ubuntu 24.04 or newer at Hetzner, DigitalOcean or anywhere else, with 2 GB of memory and an address on the internet. The ports 80 and 443 have to be open in the firewall of your provider.

```sh
curl -fsSL https://github.com/salemaljebaly/hirz/releases/latest/download/install.sh | sudo sh
```

After a minute it shows a link. Open it and make the first account: that one runs the server. Nobody can do it before you, because the link holds a code.

On another Linux with systemd, install Docker with its Compose plugin first. The command then does the rest.

## The address

Without a domain, the server has its address as its name, such as `https://203.0.113.10`, with a certificate that every browser accepts. Let's Encrypt gives those for six days, and the server renews them by itself.

With a domain, point it at the server and say so:

```sh
curl -fsSL https://github.com/salemaljebaly/hirz/releases/latest/download/install.sh | sudo sh -s -- --domain secrets.example.com
```

To change the address later:

```sh
sudo hirz-server set HIRZ_DOMAIN=secrets.example.com HIRZ_URL=https://secrets.example.com HIRZ_CERTIFICATE=domain
```

Passkeys belong to an address. People who use them have to sign in another way once and add a new one.

## Look after it

| To                              | Run                                                        |
| ------------------------------- | ---------------------------------------------------------- |
| see what runs                   | `sudo hirz-server status`                                  |
| bring it to the newest version  | `sudo hirz-server update`                                  |
| change a setting                | `sudo hirz-server set MAIL_FROM=hirz@example.com`          |
| set something nobody should see | `sudo hirz-server set SMTP_URL`, and it asks for the value |
| read what the parts say         | `sudo hirz-server logs api`                                |
| make somebody run the server    | `sudo hirz-server administrators add you@example.com`      |
| see the root key                | `sudo hirz-server root-key`                                |

An update makes a backup first. When the new version does not start, the one from before runs again, with everything that was written. Settings are in `/opt/hirz/.env`, and a `compose.override.yaml` of yours beside it is used too.

## Backups

One is made every night in `/opt/hirz/backups`, and the newest 14 stay. A backup on the same server is gone with the server, so send a copy to a storage:

```sh
sudo hirz-server set 'HIRZ_BACKUPS_TO=s3://my-bucket/hirz?region=eu-west-1' AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY
sudo hirz-server backup
```

| Storage                                                                 | `HIRZ_BACKUPS_TO`                                                                                                   |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Amazon S3                                                               | `s3://bucket/folder?region=eu-west-1`                                                                               |
| What speaks like S3: Hetzner, DigitalOcean Spaces, Cloudflare R2, MinIO | `s3://bucket/folder?region=…&endpoint=https://…`                                                                    |
| Google Cloud Storage                                                    | `gs://bucket/folder`, with `GOOGLE_APPLICATION_CREDENTIALS` or the identity of the machine                          |
| Azure Blob Storage                                                      | `https://account.blob.core.windows.net/container`, with `AZURE_CLIENT_ID` and so on, or the identity of the machine |

From then on a last backup also goes there when the server is shut down.

**Keep the root key in another place than the backups.** Without it nobody can read them, and with both anybody can:

```sh
sudo hirz-server root-key
```

To put one back:

```sh
sudo hirz-server restore newest
sudo hirz-server restore hirz-20261222-021500.dump
```

## Move to another server

On the new one, name the storage and the root key of the old one. `HIRZ_ROOT_KEY` is what `hirz-server root-key` showed there:

```sh
curl -fsSL https://github.com/salemaljebaly/hirz/releases/latest/download/install.sh | sudo sh -s -- \
  --backups-to 's3://my-bucket/hirz?region=eu-west-1' --restore \
  --set AWS_ACCESS_KEY_ID=… --set AWS_SECRET_ACCESS_KEY=… --set HIRZ_ROOT_KEY=…
```

It ends with everything the old one had when it was shut down.

## Remove it

```sh
sudo hirz-server remove
```

The data and the backups stay, and installing it again goes on with them. This deletes them too, now or later, and nothing brings them back. Copies in a storage stay:

```sh
sudo hirz-server remove --with-data
```
