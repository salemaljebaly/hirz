# Run it in a cluster

The chart starts everything Hirz needs, PostgreSQL included, with more than one copy of each part. When any one pod or its machine goes, nothing that was confirmed is lost, and people go on after a few seconds.

You need a cluster with a storage class, [Helm](https://helm.sh) and an address with a certificate. To bring secrets into a cluster, read [Kubernetes](../kubernetes.md) instead.

## Install

Write down what is yours:

```yaml
# values.yaml
url: https://secrets.example.com
ingress:
  enabled: true
  className: nginx
  annotations: { cert-manager.io/cluster-issuer: letsencrypt }
  tlsSecret: hirz-certificate
```

```sh
helm install hirz https://github.com/salemaljebaly/hirz/releases/latest/download/hirz-chart.tgz --namespace hirz --create-namespace --values values.yaml
kubectl rollout status statefulset/hirz-database --namespace hirz
kubectl rollout status deployment/hirz-api --namespace hirz
kubectl rollout status deployment/hirz-web --namespace hirz
```

Open the address and make an account. The first one runs the server.

The first install makes a root key, in the Secret `hirz-keys`. Whoever has a backup and the root key can read everything; whoever has only one of them can read nothing. So keep it in another place now:

```sh
kubectl get secret hirz-keys --namespace hirz --output go-template='{{index .data "root-key" | base64decode}}' > root-key.txt
```

To let a key service hold it instead, put `HIRZ_ROOT_KEY_SERVICE` under `settings`, as in [The root key](../self-hosting.md#the-root-key).

## What is there

| Part     | Copies | When one goes                                                                                                          |
| -------- | ------ | ---------------------------------------------------------------------------------------------------------------------- |
| API      | 2      | The other one answers                                                                                                  |
| Worker   | 2      | The other one goes on. A job that was cut off runs again                                                               |
| Web      | 2      | The other one answers                                                                                                  |
| Database | 3      | One writes, and a write is confirmed when a second one has it. That one takes over, after about 10 seconds in our test |

The members of the database agree through the Kubernetes API, with [Patroni](https://patroni.readthedocs.io). `database.replicas: 1` is enough for a trial.

To use a PostgreSQL of your own, version 18 or newer, make a Secret with its address. The user in it has to own the database and be allowed to make roles:

```yaml
database:
  external: { secret: my-database, key: url }
```

`kmip.enabled` opens a Service at port 5696 for [databases that keep their keys here](../kmip.md). Put the names at which they find it under `kmip.names`.

Every value is explained in [values.yaml](../../deploy/kubernetes/server/values.yaml). Settings such as `HIRZ_SIGN_UP` go under `settings`. Settings that nobody should read there, such as `SMTP_URL`, go into a Secret of yours, whose name you give as `settingsSecret`.

## On k3s

[k3s](https://k3s.io) is a small Kubernetes that one command installs, on one server or on many. It brings a storage class, and the way in is Traefik, so write `className: traefik` under `ingress`. With one server, `database.replicas: 1` saves memory, because three copies on one machine go down together.

Our tests run the chart on k3s, with a port of the machine as the way in. The way through its Traefik was not tested.

## When it gets more work

The chart keeps the number of copies that you give it. It does not add copies by itself when the load grows. Write more under `api.replicas`, `web.replicas` and `worker.replicas`, and run the command to [update](#update).

Machines that come and go with the load are the job of your cluster or your cloud. Hirz neither starts nor stops a machine. [How much it carries](../self-hosting.md#how-much-it-carries) says what one small server can do.

## Back up and put back

A backup is made every night at 2:15 and the newest 14 stay, in a volume of their own. Copy them out of the cluster too. To make one now:

```sh
kubectl create job backup-now --from=cronjob/hirz-backup --namespace hirz
kubectl wait --for=condition=complete job/backup-now --namespace hirz --timeout=10m
kubectl logs job/backup-now --namespace hirz
```

To put one back, name it. The server stops, and the backup takes the place of the database when all of it is there:

```sh
helm upgrade hirz https://github.com/salemaljebaly/hirz/releases/latest/download/hirz-chart.tgz --namespace hirz --values values.yaml --set backup.restore=hirz-20261222-021500.dump
kubectl wait --for=condition=complete job --selector app.kubernetes.io/instance=hirz --namespace hirz --timeout=10m
```

Then start the server again, without that value:

```sh
helm upgrade hirz https://github.com/salemaljebaly/hirz/releases/latest/download/hirz-chart.tgz --namespace hirz --values values.yaml
kubectl rollout status deployment/hirz-api --namespace hirz
```

## Update

The same command with a newer chart. The new version starts beside the old one and changes the database while people work. The version from before still runs on it, so `helm rollback hirz --namespace hirz` takes you back.

## Remove it

```sh
helm uninstall hirz --namespace hirz --wait
```

The keys, the data and the backups stay, and the next install goes on with them. This deletes them too, and nothing brings them back:

```sh
kubectl delete namespace hirz
```
