# Start here

Hirz keeps the secrets of your projects and hands them to people, programs and agents.

## 1. Start a server

On your own computer with Docker:

```sh
git clone https://github.com/salemaljebaly/hirz && cd hirz
docker compose up -d --wait
```

Open <http://localhost:3000>, make an account and a project, and paste your `.env` file into **Add secrets**. A short tour shows what there is. Start it again at any time from the menu under your name. For a server that others can reach, read [Run it yourself](self-hosting.md).

## 2. Install the command line

It comes from your own server, so its address stands in the command.

<!-- try: mine -->

```sh
curl -fsSL https://hirz.example.com/install.sh | sh
```

## 3. Start your app with the secrets

In the folder of your app:

```sh
hirz login --server https://hirz.example.com
hirz link shop --environment dev
hirz run -- npm start
```

The app gets the secrets as environment variables. A secret that is a file is there while the app runs, and gone afterwards. `hirz link` writes `.hirz.json`, which holds no secret: put it into Git, so everybody works with the same project.

## What next

<!-- cards -->

| You want to                                | Read                                                             |
| ------------------------------------------ | ---------------------------------------------------------------- |
| know what the words mean                   | [The parts](concepts.md)                                         |
| keep secrets in order                      | [Work with secrets](secrets.md)                                  |
| bring what you have in another tool        | [Move here](migrate/README.md)                                   |
| read secrets inside a program              | [Libraries](libraries.md)                                        |
| find secrets that leaked into a repository | [Find leaked secrets](scanning.md)                               |
| sign Android and iOS apps                  | [Mobile apps](mobile.md)                                         |
| use them in a build or a cluster           | [Builds](ci.md), [Kubernetes](kubernetes.md)                     |
| have certificates of your own              | [Certificates](certificates.md)                                  |
| let an agent work without seeing keys      | [Agents](agents.md)                                              |
| stop sharing passwords of databases        | [Dynamic secrets](dynamic-secrets.md), [Rotations](rotations.md) |
| open servers without knowing the password  | [Servers and databases](accounts.md)                             |

## Read this with an AI tool

| On your server              | What it is                                                |
| --------------------------- | --------------------------------------------------------- |
| `/llms.txt`                 | Every page with one line about it. Give a tool this first |
| `/llms-full.txt`            | All pages in one file                                     |
| `/docs/agents.md`           | One page as text. Every address works with `.md`          |
| `/openapi.json`, and `/mcp` | [The API](api.md), described and as tools                 |

**Copy for an AI tool** at the top of a page copies its text.
