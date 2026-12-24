# وكيل في Kubernetes

يعمل الوسيط داخل العنقود. وتسمح سياسة شبكة للـ pods الخاصة بالوكلاء بالوصول إليه ولا شيء غيره. ويحتاج عنقودك إلى إضافة شبكة تطبّق السياسات.

```sh
kubectl create namespace agents
kubectl create secret generic hirz-proxy --namespace agents \
  --from-literal=token="$(hirz call proxies.create --body '{ "name": "Cluster" }' --reveal --get token)"
```

```yaml
# proxy.yaml
apiVersion: apps/v1
kind: Deployment
metadata: { name: hirz-proxy, namespace: agents }
spec:
  selector: { matchLabels: { app: hirz-proxy } }
  template:
    metadata: { labels: { app: hirz-proxy } }
    spec:
      automountServiceAccountToken: false
      containers:
        - name: proxy
          image: hirz/cli
          args: [proxy, --folder, /data]
          env:
            - { name: HIRZ_URL, value: "https://hirz.example.com" }
            - { name: HIRZ_PROXY_ALLOW, value: internet }
            - { name: HIRZ_PROXY_TOKEN, valueFrom: { secretKeyRef: { name: hirz-proxy, key: token } } }
          ports: [{ containerPort: 4180 }]
          readinessProbe: { httpGet: { path: /health, port: 4180 } }
          securityContext:
            runAsNonRoot: true
            readOnlyRootFilesystem: true
            allowPrivilegeEscalation: false
            capabilities: { drop: [ALL] }
          volumeMounts: [{ name: data, mountPath: /data }]
        # A port that the policy closes, so agents can see when it does.
        - name: closed-by-the-policy
          image: hirz/cli
          command: [bun, -e, "Bun.serve({ port: 4181, fetch: () => new Response() })"]
      volumes: [{ name: data, emptyDir: {} }]
---
apiVersion: v1
kind: Service
metadata: { name: hirz-proxy, namespace: agents }
spec:
  selector: { app: hirz-proxy }
  ports: [{ name: proxy, port: 4180 }, { name: closed, port: 4181 }]
---
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata: { name: agents-use-the-proxy, namespace: agents }
spec:
  podSelector: { matchLabels: { hirz.dev/agent: "true" } }
  policyTypes: [Egress]
  egress:
    - to: [{ podSelector: { matchLabels: { app: hirz-proxy } } }]
      ports: [{ port: 4180 }]
    - to: [{ namespaceSelector: { matchLabels: { kubernetes.io/metadata.name: kube-system } } }]
      ports: [{ port: 53, protocol: UDP }, { port: 53, protocol: TCP }]
```

```sh
kubectl apply -f proxy.yaml
kubectl rollout status deployment/hirz-proxy --namespace agents --timeout 120s
```

## شغّل وكيلًا

```yaml
# agent.yaml
apiVersion: batch/v1
kind: Job
metadata: { name: ticket-7, namespace: agents }
spec:
  backoffLimit: 0
  template:
    metadata: { labels: { hirz.dev/agent: "true" } }
    spec:
      restartPolicy: Never
      automountServiceAccountToken: false
      initContainers:
        - name: wait-for-the-policy
          image: my-image
          command:
            - sh
            - -c
            - |
              until curl -s --max-time 2 -o /dev/null http://hirz-proxy:4180/health; do sleep 1; done
              while curl -s --max-time 2 -o /dev/null http://hirz-proxy:4181; do sleep 1; done
      containers:
        - name: agent
          image: my-image
          command:
            - sh
            - -c
            - |
              eval "$(curl -fsS -H "x-hirz-session: $HIRZ_AGENT_TOKEN" "$HIRZ_AGENT_PROXY/setup.sh")"
              my-agent
          env:
            - { name: HIRZ_AGENT_PROXY, value: "http://hirz-proxy:4180" }
            - { name: HIRZ_AGENT_TOKEN, valueFrom: { secretKeyRef: { name: ticket-7, key: token } } }
```

```sh
kubectl create secret generic ticket-7 --namespace agents \
  --from-literal=token="$(hirz start helper --task "Answer ticket 7" --for 1h --reveal)"
kubectl apply -f agent.yaml
kubectl wait --for=condition=complete job/ticket-7 --namespace agents --timeout 120s
kubectl logs job/ticket-7 --namespace agents
```

تطبّق عناقيد كثيرة السياسة بعد لحظة من بدء الـ pod. فتنتظر الحاوية الأولى حتى يُغلق المخرج، ولا يراه الوكيل مفتوحًا أبدًا.

تترك السياسة أسئلة الأسماء (DNS) مفتوحة، لأن معظم البرامج تحتاجها. ويستطيع وكيل خبيث أن يخرج قليلًا من البيانات بهذا الطريق. فإذا كان ذلك مهمًا فاترك القاعدة الأخيرة واستعمل عنوان الخدمة.

يصنع كل بدء جديد للوسيط شهادة جديدة. وعندها يجب أن يبدأ الوكلاء العاملون من جديد. ووحدة تخزين دائمة بدلًا من `emptyDir` تغنيك عن ذلك.
