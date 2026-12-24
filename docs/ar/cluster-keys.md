# تشفير أسرار العنقود

يحفظ Kubernetes الـ Secrets لديه في etcd، ويستطيع كل من لديه نسخة احتياطية منه أن يقرأها. ومع مفتاح من هنا يشفّرها خادم الـ API أولًا. ولا يصل المفتاح إلى العنقود أبدًا.

هذا لعنقود تتحكم أنت في control plane الخاص به. أما العناقيد المُدارة فلا تقبل إلا مفاتيح سحابتها.

> **يجب أن يعمل Hirz خارج هذا العنقود.** يطلب خادم الـ API المفتاح منه عندما يبدأ. ولو كان Hirz في الداخل لما استطاع أي منهما أن يبدأ.

## 1. أنشئ المفتاح وجهازًا

1. في المشروع افتح **مفاتيح التشفير** وأنشئ مفتاحًا للتشفير اسمه `cluster`.
2. أنشئ دورًا يسمح بـ **الاطلاع على مفاتيح التشفير** و**التشفير بمفتاح** و**فك التشفير بمفتاح** لهذا المفتاح.
3. أنشئ جهازًا يدخل بمعرّف عميل وسر، وأعطه ذلك الدور في المشروع.

## 2. شغّل البرنامج بجانب خادم الـ API

نفّذ هذا على كل جهاز في الـ control plane. اكتب من هو:

```ini
# /etc/hirz/keys.env
HIRZ_URL=https://hirz.example.com
HIRZ_PROJECT=shop
HIRZ_CLIENT_ID=<client id>
HIRZ_CLIENT_SECRET=<secret>
```

وكيف يعمل:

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

## 3. أخبر خادم الـ API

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

يقرأ السطر الأخير ما لم يُشفَّر بعد. وفي عنقود أُنشئ بـ kubeadm أضف هذه الأسطر إلى `/etc/kubernetes/manifests/kube-apiserver.yaml`. بعدها يعيد خادم الـ API تشغيل نفسه.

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

## 4. شفّر ما هو موجود من قبل

تُشفَّر الـ Secrets الجديدة من الآن. وهذا يكتب القديمة مرة أخرى:

```sh
kubectl get secrets --all-namespaces -o json | kubectl replace -f -
```

ثم أزل `- identity: {}` من `encryption.yaml`، فلا يستطيع أحد وضع Secret غير مشفّر.

## نسخة جديدة من المفتاح

اصنعها في لوحة التحكم، أو دعها تأتي وحدها. يلاحظها خادم الـ API خلال دقيقة تقريبًا ويستعملها لما يُكتب بعدها. ولنقل كل شيء نفّذ أمر الخطوة 4 مرة أخرى. وبعدها تستطيع إيقاف النسخة القديمة.

## عندما يتعذّر الوصول إلى Hirz

العنقود الذي يعمل يستمر. يطلب خادم الـ API المفتاح عندما يبدأ وعندما توجد نسخة جديدة، ويعمل وحده فيما بينهما. وما لا يعمل بلا Hirz هو بدء خادم API. فشغّل [أكثر من نسخة](deploy/kubernetes.md) منه.

وإذا تعذّرت قراءة الـ Secrets فالسبب في `journalctl -u hirz-keys`.

إذا أوقفت المفتاح فلن يقرأ العنقود أي Secret بعد البدء التالي لخادم الـ API. **وإذا حذفته ضاعت إلى الأبد.**

جُرّب هذا مع Kubernetes 1.37 في عنقود من [kind](https://kind.sigs.k8s.io).
