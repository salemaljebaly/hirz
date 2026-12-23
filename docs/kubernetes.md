# Kubernetes

This is about bringing secrets into a cluster. To run Hirz itself there, read [Run it in a cluster](deploy/kubernetes.md). To encrypt what the cluster itself stores, read [Encrypt the secrets of a cluster](cluster-keys.md).

There are four ways to bring secrets into a cluster. All of them sign in with the service account of the pod or the namespace, so no token of Hirz is stored in the cluster.

| You want                                                 | Use                         |
| -------------------------------------------------------- | --------------------------- |
| An ordinary Secret that stays up to date                 | `HirzSecret`                |
| A database user of its own that ends by itself           | `HirzLease`                 |
| Files in the memory of a pod, and nothing in the cluster | the label `hirz.dev/inject` |
| The same through the Secrets Store CSI driver            | `SecretProviderClass`       |

## Install

```sh
helm install hirz-operator https://github.com/salemaljebaly/hirz/releases/latest/download/hirz-operator-chart.tgz --namespace hirz --create-namespace \
  --set url=https://hirz.example.com
```

`--set 'namespaces={shop,billing}'` gives the operator rights in these namespaces only.

Then make a machine in Hirz with the way to sign in **Kubernetes**: the address of the cluster, the namespace and the service account that may come in. Give it a role in the project.

## A Secret of the cluster

```yaml
apiVersion: hirz.dev/v1
kind: HirzSecret
metadata: { name: shop, namespace: shop }
spec:
  project: shop
  environment: prod
  signIn: { machine: 0198c6a2-0000-7000-8000-000000000000, serviceAccount: default }
  secret: { name: shop }
```

A change arrives in a moment. Deployments, stateful sets and daemon sets that take the changed key as a variable are started again, one pod after the other. `restart: never` leaves that to you, and `restart: all` also counts Secrets that are mounted as files.

`secret.template` makes keys of your own, such as `url: "postgres://shop:{{ PASSWORD }}@db/shop"`. With `secret.type: kubernetes.io/tls` and the like the Secret has the type that the cluster expects.

When the object is deleted the Secret stays, so a running program loses nothing. `whenDeleted: delete` removes it too.

`kubectl get hirzsecrets` says for each one whether it is ready, and why not.

## A Secret of the cluster, sent to Hirz

`HirzPush` goes the other way, for values that something inside the cluster makes.

```yaml
apiVersion: hirz.dev/v1
kind: HirzPush
metadata: { name: made-here, namespace: shop }
spec:
  project: shop
  environment: prod
  path: /cluster
  signIn: { machine: 0198c6a2-0000-7000-8000-000000000000 }
  secret: { name: made-here }
```

## A credential of its own

`HirzLease` keeps a credential of a [dynamic secret](dynamic-secrets.md) in a Secret.

```yaml
apiVersion: hirz.dev/v1
kind: HirzLease
metadata: { name: orders, namespace: shop }
spec:
  project: shop
  dynamic: orders
  signIn: { machine: 0198c6a2-0000-7000-8000-000000000000 }
  secret:
    name: orders
    template: { DATABASE_URL: "{{ url }}" }
```

It is made longer while it can be. Before it ends there is a new one, and what uses the Secret is started again while the old one still works. When the object is deleted, the credential ends and the Secret goes.

A credential ends without the operator. When you take the operator away, the programs that use one stop getting in at its end.

## Files in the memory of a pod

```yaml
apiVersion: v1
kind: Pod
metadata:
  name: shop
  labels: { hirz.dev/inject: "true" }
  annotations:
    hirz.dev/machine: 0198c6a2-0000-7000-8000-000000000000
    hirz.dev/project: shop
    hirz.dev/environment: prod
    hirz.dev/template.database.conf: "password = {{ PASSWORD | json }}"
spec:
  containers:
    - { name: shop, image: shop }
```

The files are in `/hirz/secrets` before the program starts, and they change when a secret changes. Without a template there is one file, `secrets.env`.

| Annotation   | Meaning                                              | Usual           |
| ------------ | ---------------------------------------------------- | --------------- |
| `path`       | The folder of the secrets                            | `/`             |
| `folder`     | Where the files are                                  | `/hirz/secrets` |
| `file`       | The name of the file with all of them                | `secrets.env`   |
| `format`     | `env`, `json` or `yaml`                              | `env`           |
| `containers` | Only these containers see the files                  | all             |
| `mode`       | The rights of the files                              | `0444`          |
| `once`       | `true`: written at the start and not kept up to date | `false`         |

## The Secrets Store CSI driver

Install the driver, then `--set csi.enabled=true`.

```yaml
apiVersion: secrets-store.csi.x-k8s.io/v1
kind: SecretProviderClass
metadata: { name: shop, namespace: shop }
spec:
  provider: hirz
  parameters:
    machine: 0198c6a2-0000-7000-8000-000000000000
    project: shop
    environment: prod
    objects: |
      - { file: password, secret: PASSWORD }
      - { file: db.conf, template: "{{ HOST }} {{ PASSWORD }}" }
```
