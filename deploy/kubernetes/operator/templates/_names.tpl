{{- define "hirz.labels" -}}
app.kubernetes.io/name: hirz-operator
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
helm.sh/chart: {{ .Chart.Name }}-{{ .Chart.Version }}
{{- end }}
{{- define "hirz.pods" -}}
app.kubernetes.io/name: hirz-operator
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end }}
{{- define "hirz.image" -}}
{{ .Values.image.repository }}:{{ .Values.image.tag | default .Chart.AppVersion }}
{{- end }}
{{- define "hirz.settings" -}}
- { name: HIRZ_URL, value: {{ required "Set url to the address of your Hirz server." .Values.url | quote }} }
- { name: HIRZ_OTHER_SERVERS, value: {{ join "," .Values.otherServers | quote }} }
- { name: HIRZ_VERSION, value: {{ .Chart.AppVersion | quote }} }
{{- if .Values.allowHttp }}
- { name: HIRZ_ALLOW_HTTP, value: "1" }
{{- end }}
{{- end }}
{{- define "hirz.locked" -}}
runAsUser: {{ . }}
runAsNonRoot: {{ ne (int .) 0 }}
allowPrivilegeEscalation: false
readOnlyRootFilesystem: true
capabilities: { drop: [ALL] }
seccompProfile: { type: RuntimeDefault }
{{- end }}
