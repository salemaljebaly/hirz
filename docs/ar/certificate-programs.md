# برامج تجلب الشهادات بنفسها

تستطيع برامج كثيرة أن تحصل على الشهادات وحدها: خوادم الويب والعناقيد والموجّهات والهواتف. وهي تتكلم ACME أو EST أو SCEP، وهذا الخادم يجيب الثلاثة.

1. في المشروع افتح **الشهادات** ثم **السلطات والقواعد**.
2. عند **البرامج** اضغط **إضافة برنامج**. حدد كيف يسأل، وبأي قاعدة.
3. تحصل على عنوان ومعرّف مفتاح ومفتاح. وترى المفتاح مرة واحدة. وتحتها إعداد البرنامج جاهزًا للنسخ.

يحصل البرنامج على ما تسمح به [القاعدة](certificates.md#rules) ولا شيء غيره. ويجدد شهاداته بنفسه. وإذا أبطلت واحدة علم بذلك وحصل على أخرى.

## Caddy

```caddyfile
# Caddyfile
shop.internal {
  tls {
    issuer acme {
      dir https://hirz.example.com/acme/…/directory
      eab KEY_ID KEY
    }
  }
  reverse_proxy localhost:8080
}
```

```sh
sudo caddy start
```

## certbot

```sh
sudo certbot certonly --standalone \
  --server https://hirz.example.com/acme/…/directory \
  --eab-kid KEY_ID --eab-hmac-key KEY \
  --agree-tos --register-unsafely-without-email -d shop.internal
```

ومن ذلك الحين يجددها certbot. وإذا أبطلت شهادة حصل على أخرى في المرة التالية التي يعمل فيها.

## Kubernetes

يجلب [cert-manager](https://cert-manager.io) الشهادات إلى الـ Secrets في عنقود.

```yaml
# issuer.yaml
apiVersion: v1
kind: Secret
metadata: { name: hirz-key, namespace: cert-manager }
stringData:
  key: KEY
---
apiVersion: cert-manager.io/v1
kind: ClusterIssuer
metadata: { name: hirz }
spec:
  acme:
    server: https://hirz.example.com/acme/…/directory
    externalAccountBinding:
      keyID: KEY_ID
      keySecretRef: { name: hirz-key, key: key }
    privateKeySecretRef: { name: hirz-account }
    solvers:
      - http01: { ingress: {} }
---
apiVersion: cert-manager.io/v1
kind: Certificate
metadata: { name: shop }
spec:
  secretName: shop-tls
  dnsNames: [shop.internal]
  issuerRef: { kind: ClusterIssuer, name: hirz }
```

```sh
kubectl apply -f issuer.yaml
kubectl wait --for=condition=Ready certificate/shop
```

والـ Ingress الذي عليه الـ annotation `cert-manager.io/cluster-issuer: hirz` يحصل على شهادته من هنا أيضًا.

## الموجّهات والطابعات والهواتف

ينتشر في الأجهزة بروتوكولان أقدم. اختر الذي تذكره إعدادات الجهاز.

يحتاج **EST** إلى HTTPS، فيلزم أن تكون لخادمك شهادة يثق بها الجهاز. ويوضع اسم المستخدم وكلمة المرور في الجهاز، ويُسمّى آخر جزء من العنوان في الغالب label. ويبدو الأمر هكذا مع [strongSwan](https://docs.strongswan.org):

```sh
pki --gen --type ecdsa --size 256 --outform pem > device.key
pki --req --in device.key --dn "CN=device.shop.internal" --san device.shop.internal > device.csr
pki --est --url https://hirz.example.com --label USER --cacert https-root.pem \
  --userpass 'USER:PASSWORD' --in device.csr --outform pem > device.crt
```

والملف `https-root.pem` هو الجذر الذي جاءت منه شهادة HTTPS الخاصة بخادمك.

ولا يحتاج **SCEP** إلا إلى كلمة مرور، تُسمّى في الغالب challenge. ويعمل بلا HTTPS، لأن كل رسالة مشفّرة وموقّعة بنفسها.

```sh
pki --scepca --url https://hirz.example.com/scep/USER --caout root.crt --raout ra.crt
pki --gen --type rsa --size 2048 --outform pem > device.key
pki --scep --url https://hirz.example.com/scep/USER --password 'PASSWORD' --in device.key \
  --cacert-enc ra.crt --cacert-sig ra.crt --cacert root-1.crt --cacert root.crt \
  --dn "CN=device.shop.internal" --san device.shop.internal --outform pem > device.crt
```

يُرفض الجهاز الذي لا يعرف إلا DES أو 3DES أو MD5 أو SHA-1، فهذه يمكن كسرها اليوم. ويحتاج إلى AES وSHA-256.

وفي المرة التالية يوقّع الجهاز بالشهادة التي لديه. فلا يحتاج إلى كلمة مرور، ويحصل على الأسماء نفسها من جديد.

## حواسيب Windows

يستطيع Windows أن يسجّل عند عنوان، بلا خادم شهادات من Microsoft. نفّذ هذا مرة واحدة على كل حاسوب، بصلاحيات المسؤول:

```powershell
$key = ConvertTo-SecureString 'PASSWORD' -AsPlainText -Force
$who = New-Object PSCredential 'USER', $key
Add-CertificateEnrollmentPolicyServer -Url https://hirz.example.com/windows/USER/policy `
  -Context Machine -Credential $who -AutoEnrollmentEnabled
certutil -pulse
```

لا يثق Windows إلا بعنوان فيه HTTPS. ويجب أن تكون أسماء الحواسيب في القاعدة.

> لم يُجرَّب هذا على حاسوب Windows بعد. اختبرناه مع cepces، وهو برنامج لـ Linux يتكلم البروتوكول نفسه.

## برامج أخرى

في كل برنامج يعرف ACME ثلاثة حقول لهذا: عنوان الـ directory ومعرّف المفتاح والمفتاح. وتُسمّى في الغالب EAB، أي External Account Binding.

## عندما يجب أن يثبت البرنامج أسماءه

من لديه المفتاح يحصل على شهادات لكل اسم في القاعدة. ويكفي ذلك إذا كنت تثق بالجهاز.

ويطلب خياران أكثر من ذلك:

- **عليه أن يثبت أسماءه.** ينظر هذا الخادم هل يؤدي الاسم إلى البرنامج فعلًا، كما تفعل السلطات العامة.
- **بلا مفتاح.** يجوز لكل من يصل إلى العنوان أن يسأل، وعليه أن يثبت الأسماء. استعمله للبرامج التي ليس فيها حقل للمفتاح.

| الطريقة       | ما ينظر فيه هذا الخادم                                           |
| ------------- | ---------------------------------------------------------------- |
| `http-01`     | صفحة من البرنامج، على المنفذ 80 للاسم                             |
| `tls-alpn-01` | شهادة يعرضها البرنامج، على المنفذ 443                            |
| `dns-01`      | سجل TXT عند `_acme-challenge`. وتحتاج إليه الأسماء التي فيها نجمة |

في الطريقتين الأوليين يجب أن يصل هذا الخادم إلى البرنامج. فإذا كان في شبكتك الخاصة فاضبط `HIRZ_ALLOW_PRIVATE_TARGETS=true`. وإذا كانت أسماؤك في خادم أسماء خاص بك فاذكره في `HIRZ_NAME_SERVERS`.

## عندما يجب أن يوافق أحد أولًا

مع قاعدة تحتاج إلى موافقة ينتظر البرنامج. ومعظم البرامج تتوقف بعد دقيقة أو اثنتين وتعيد المحاولة لاحقًا. وحينها يكون شخص قد وافق فيحصل على شهادته. ولا تسأل التجديدات من جديد.
