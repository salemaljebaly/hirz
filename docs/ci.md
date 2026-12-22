# Secrets in a build

A build signs in with the token that its platform gives to every job. Nothing is stored in the settings of the repository, so nothing can be stolen from there.

## How a machine signs in

1. Open **Machines** and make a new one.
2. Add a way to sign in. For a build it is **OpenID Connect**: the address of the platform and which repository and branch may come in.
3. Give the machine the role **viewer** in the project.

The same from the command line:

```bash
hirz call machines.create --body '{"name":"Deploy pipeline"}'
```

| Platform  | Address of the platform                       | Subject, as an example                            |
| --------- | --------------------------------------------- | ------------------------------------------------- |
| GitHub    | `https://token.actions.githubusercontent.com` | `repo:acme/shop:ref:refs/heads/main`              |
| GitLab    | `https://gitlab.com`                          | `project_path:acme/shop:ref_type:branch:ref:main` |
| Bitbucket | shown in the settings of the repository       | shown in the settings of the repository           |
| Jenkins   | the address of your Jenkins                   | the address of the job                            |

## GitHub

```yaml
permissions: { id-token: write, contents: read }
steps:
  - uses: actions/checkout@v6
  - uses: ./ci/github
    with:
      url: https://hirz.example.com
      machine: 0198c6a2-0000-7000-8000-000000000000
      project: shop
      environment: prod
      need: DB_URL,API_KEY
  - run: ./deploy.sh
```

Every value is hidden in the log before a step can use it. With `as: outputs` or `as: file` they go to the outputs of the step or into a file instead of the variables.

## GitLab, Bitbucket, Jenkins

- GitLab: include [ci/gitlab/template.yml](../ci/gitlab/template.yml) and let the job extend `.hirz`.
- Bitbucket: copy the step from [ci/bitbucket/bitbucket-pipelines.yml](../ci/bitbucket/bitbucket-pipelines.yml).
- Jenkins: put [ci/jenkins/vars](../ci/jenkins/vars) into a shared library and call `hirzRun`.

These three run `hirz run`, which searches what the program prints and shows values as `***`. Their scripts were run in our tests, but not yet on the platforms themselves.

## Any other platform

```bash
export HIRZ_URL=https://hirz.example.com HIRZ_SIGN_IN=oidc HIRZ_MACHINE=<id> HIRZ_ID_TOKEN=<token of the job>
curl -fsSL "$HIRZ_URL/install.sh" | sh
hirz run --project shop --environment prod --need DB_URL -- ./deploy.sh
```
