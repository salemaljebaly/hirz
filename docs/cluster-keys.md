# Encrypt the secrets of a cluster

Kubernetes keeps its Secrets in etcd, where whoever has a backup of it can read them. With a key from here the API server encrypts them first. The key never comes to the cluster.

This is for a cluster whose control plane is yours. A managed one takes keys of its own cloud only.

> **Hirz has to run outside this cluster.** The API server asks it for the key when it starts. If Hirz ran inside, neither of them could start.

## 1. Make the key and a machine

1. In the project open **Encryption keys** and make one for encrypting, with the name `cluster`.
2. Make a role that allows **See encryption keys**, **Encrypt with a key** and **Decrypt with a key** for this key.
3. Make a machine that signs in with a client ID and a secret, and give it that role in the project.

## 2. Start the program beside the API server

Do this on every machine of the control plane. Write who it is:

```ini
# /etc/hirz/keys.env
HIRZ_URL=https://hirz.example.com
HIRZ_PROJECT=shop
HIRZ_CLIENT_ID=<client id>
HIRZ_CLIENT_SECRET=<secret>
```

And how it runs:

```ini
# /etc/systemd/system/hirz-keys.service
[Unit]
Description=The key of the cluster, from Hirz
Wants=network-online.target
After=network-online.target
Before=kubelet.service

[Service]
ExecStart=/usr/local/bin/hirz key kubernetes cluster --socket /run/hirz/keys.sock
EnvironmentFile=/etc/hirz/keys.env
RuntimeDirectory=hirz
RuntimeDirectoryPreserve=yes
Restart=always
RestartSec=2
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes

[Install]
WantedBy=multi-user.target
```

```sh
curl -fsSL https://hirz.example.com/install.sh | sudo env HIRZ_BIN=/usr/local/bin sh
sudo chmod 600 /etc/hirz/keys.env
sudo systemctl enable --now hirz-keys
```

## 3. Tell the API server

```yaml
# /etc/hirz/encryption.yaml
apiVersion: apiserver.config.k8s.io/v1
kind: EncryptionConfiguration
resources:
  - resources: [secrets]
    providers:
      - kms: { apiVersion: v2, name: hirz, endpoint: "unix:///run/hirz/keys.sock" }
      - identity: {}
```

The last line reads what is not encrypted yet. In a cluster made with kubeadm add these lines to `/etc/kubernetes/manifests/kube-apiserver.yaml`. The API server then starts again by itself.

```yaml
spec:
  containers:
    - command:
        - --encryption-provider-config=/etc/hirz/encryption.yaml
      volumeMounts:
        - { name: hirz, mountPath: /etc/hirz/encryption.yaml, subPath: encryption.yaml, readOnly: true }
        - { name: hirz-keys, mountPath: /run/hirz }
  volumes:
    - { name: hirz, hostPath: { path: /etc/hirz, type: Directory } }
    - { name: hirz-keys, hostPath: { path: /run/hirz, type: Directory } }
```

## 4. Encrypt what is already there

New Secrets are encrypted from now on. This writes the old ones once more:

```sh
kubectl get secrets --all-namespaces -o json | kubectl replace -f -
```

Then take `- identity: {}` out of `encryption.yaml`, so nobody can put in a Secret that is not encrypted.

## A new version of the key

Make it in the dashboard, or let it come on its own. The API server notices within a minute or so and uses it for whatever is written next. To move everything, run the command of step 4 again. After that you can turn the old version off.

## When Hirz cannot be reached

A cluster that runs goes on. The API server asks for the key when it starts and when there is a new version, and works alone in between. What does not work without Hirz is starting an API server. Run [more than one copy](deploy/kubernetes.md) of it.

When Secrets cannot be read, `journalctl -u hirz-keys` says why.

Turn the key off, and the cluster can read no Secret after the next start of its API server. **Delete the key, and they are lost for good.**

Tried with Kubernetes 1.37 in a cluster of [kind](https://kind.sigs.k8s.io).
