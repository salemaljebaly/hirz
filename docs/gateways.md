# Reach a private network

A database that only your own network can reach needs no open port. A small program inside that network calls the server and waits. When the server needs the database, the connection goes through that call.

1. Open **Gateways**, make one and copy its token. It shows once.
2. Start the program on a machine inside the network:

   ```sh
   export HIRZ_URL=https://secrets.example.com
   export HIRZ_GATEWAY_TOKEN=hzg_…
   hirz gateway --allow db.internal:5432
   ```

   Or as a container:

   ```sh
   docker run -d --restart unless-stopped -e HIRZ_URL -e HIRZ_GATEWAY_TOKEN hirz/cli gateway --allow db.internal:5432
   ```

3. Choose the gateway in a connection, under **Way**. Syncs, rotations and dynamic secrets of that connection go through it from then on.

## Where it may go

`--allow` names the places: `db.internal:5432`, `*.internal`, `10.0.0.0/8:5432`. Repeat it for more, or put them in `HIRZ_GATEWAY_ALLOW` with commas between. The server cannot change this list.

Without a list the gateway goes anywhere except to its own machine and to the addresses where clouds hand out credentials.

## More than one

Start the program with the same token on a second machine. Connections go to both. When one is gone, the next connection takes the other within ten seconds. What was open at that moment breaks.

When none has answered for a minute, everybody who manages connections is told once, and once more when it is back.

## What passes, and who can read it

The server and the gateway each have a key of their own, and every connection makes new ones ([Noise KK](https://noiseprotocol.org/noise.html) with X25519 and AES-256-GCM). The gateway answers to nobody but its server. The relay in the middle sees which gateway is asked, when and how much. It cannot read, change or repeat anything.

A new token cuts off whatever runs with the old one within twenty seconds.

## A relay of your own

The server is its own relay. To keep that traffic away from it, run a relay somewhere both sides reach:

```sh
export HIRZ_RELAY_SECRET=$(openssl rand -hex 32)
hirz relay --port 4100
```

Give the server the same `HIRZ_RELAY_SECRET` and `HIRZ_RELAY_URL=https://relay.example.com`. Put a proxy with a certificate in front that passes web sockets on.

A proxy in front of the server has to send `/v1/relay/*` to the API and pass web sockets on. The door in `compose.yaml` does.
