{{- define "hirz.name" -}}
{{ .Release.Name | trunc 40 | trimSuffix "-" }}
{{- end }}
{{- define "hirz.pods" -}}
app.kubernetes.io/name: hirz
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end }}
{{- define "hirz.labels" -}}
{{ include "hirz.pods" . }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
helm.sh/chart: {{ .Chart.Name }}-{{ .Chart.Version }}
{{- end }}
{{- define "hirz.image" -}}
image: {{ .root.Values.image.repository }}/{{ .name }}:{{ .root.Values.image.tag | default .root.Chart.AppVersion }}
{{- with index .root.Values.image.digests .name }}@{{ . }}{{ end }}
imagePullPolicy: {{ .root.Values.image.pullPolicy }}
{{- end }}
{{- define "hirz.keys" -}}
{{ .Values.keys.existingSecret | default (printf "%s-keys" (include "hirz.name" .)) }}
{{- end }}
{{- define "hirz.locked" -}}
allowPrivilegeEscalation: false
readOnlyRootFilesystem: true
capabilities: { drop: [ALL] }
{{- end }}
{{- define "hirz.user" -}}
runAsUser: {{ . }}
runAsGroup: {{ . }}
fsGroup: {{ . }}
fsGroupChangePolicy: OnRootMismatch
runAsNonRoot: true
seccompProfile: { type: RuntimeDefault }
{{- end }}
{{- define "hirz.database" -}}
{{- if .Values.database.external.secret -}}
name: {{ .Values.database.external.secret }}
key: {{ .Values.database.external.key }}
{{- else -}}
name: {{ include "hirz.keys" . }}
key: database-url
{{- end }}
{{- end }}
{{/* Where a pod may run. Copies of one part keep away from each other when there is room. */}}
{{- define "hirz.places" -}}
{{- with .root.Values.imagePullSecrets }}
imagePullSecrets: {{- toYaml . | nindent 2 }}
{{- end }}
{{- with .root.Values.nodeSelector }}
nodeSelector: {{- toYaml . | nindent 2 }}
{{- end }}
{{- with .root.Values.tolerations }}
tolerations: {{- toYaml . | nindent 2 }}
{{- end }}
topologySpreadConstraints:
  {{- range list "kubernetes.io/hostname" "topology.kubernetes.io/zone" }}
  - maxSkew: 1
    topologyKey: {{ . }}
    whenUnsatisfiable: ScheduleAnyway
    labelSelector:
      matchLabels: {{- include "hirz.pods" $.root | nindent 8 }}
        app.kubernetes.io/component: {{ $.part }}
  {{- end }}
{{- end }}
{{/* A pod with the tools, the address of the database and the volume of the backups. */}}
{{- define "hirz.tools" }}
metadata:
  labels:
    {{- include "hirz.pods" .root | nindent 4 }}
    app.kubernetes.io/component: tools
spec:
  automountServiceAccountToken: false
  restartPolicy: OnFailure
  securityContext: {{- include "hirz.user" 70 | nindent 4 }}
  {{- with .root.Values.imagePullSecrets }}
  imagePullSecrets: {{- toYaml . | nindent 4 }}
  {{- end }}
  containers:
    - name: tools
      {{- include "hirz.image" (dict "root" .root "name" "tools") | nindent 6 }}
      command: {{ toJson .command }}
      env:
        - { name: HIRZ_KEEP_BACKUPS, value: {{ .root.Values.backup.keep | quote }} }
      securityContext: {{- include "hirz.locked" .root | nindent 8 }}
      volumeMounts:
        - { name: database, mountPath: /keys/database, readOnly: true }
        - { name: backups, mountPath: /backups }
        - { name: tmp, mountPath: /tmp }
  volumes:
    - name: tmp
      emptyDir: {}
    - name: database
      secret:
        secretName: {{ .database.name }}
        defaultMode: 0440
        items: [{ key: {{ .database.key }}, path: url }]
    - name: backups
      persistentVolumeClaim: { claimName: {{ include "hirz.name" .root }}-backups }
{{- end }}
