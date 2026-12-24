{{/*
Common labels for every resource.
*/}}
{{- define "xrules.labels" -}}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" }}
app.kubernetes.io/name: {{ .Chart.Name }}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end }}

{{/*
Per-component selector.
*/}}
{{- define "xrules.selector" -}}
app.kubernetes.io/name: {{ .Chart.Name }}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/component: {{ .component }}
{{- end }}

{{/*
The image of a part: dict "root" . "image" .Values.<part>.image
*/}}
{{- define "xrules.image" -}}
{{- with .root.Values.global.imageRegistry }}{{ trimSuffix "/" . }}/{{ end }}{{ .image.repository }}:{{ .image.tag | default .root.Chart.AppVersion }}
{{- end }}

{{/*
What every pod of XRules has: no root, no rights in the cluster.
*/}}
{{- define "xrules.pod" -}}
automountServiceAccountToken: false
securityContext: {{- toYaml .Values.podSecurityContext | nindent 2 }}
{{- with .Values.global.imagePullSecrets }}
imagePullSecrets: {{- toYaml . | nindent 2 }}
{{- end }}
{{- end }}

{{- define "xrules.container" -}}
securityContext: { allowPrivilegeEscalation: false, capabilities: { drop: [ALL] } }
{{- end }}

{{- define "xrules.secretName" -}}
{{- .Values.existingSecret | default (printf "%s-secrets" .Release.Name) }}
{{- end }}

{{/*
One variable out of the Secret: dict "root" . "name" "JWT_SECRET" ["key" "…"] ["optional" true]
*/}}
{{- define "xrules.fromSecret" -}}
- name: {{ .name }}
  valueFrom: { secretKeyRef: { name: {{ include "xrules.secretName" .root }}, key: {{ .key | default .name }}{{ if .optional }}, optional: true{{ end }} } }
{{- end }}

{{/*
The address people use, without a slash at the end; empty when it is not known.
*/}}
{{- define "xrules.publicUrl" -}}
{{- if .Values.publicUrl }}{{ trimSuffix "/" .Values.publicUrl }}
{{- else if .Values.ingress.enabled }}{{ ternary "https" "http" .Values.ingress.tls.enabled }}://{{ .Values.ingress.host }}
{{- end }}
{{- end }}

{{/*
The settings of the backend, for the step that makes the tables and for the API itself.
*/}}
{{- define "xrules.backendEnv" -}}
{{- $url := include "xrules.publicUrl" . -}}
- { name: NODE_ENV, value: production }
- { name: PORT, value: "4000" }
- { name: XRULES_ENV, value: {{ .Values.environment | quote }} }
- { name: TZ, value: {{ .Values.timeZone | quote }} }
- { name: DISPLAY_TZ, value: {{ .Values.timeZone | quote }} }
- { name: ENGINE_HUB_URL, value: "http://{{ .Release.Name }}-engine:{{ .Values.engine.service.httpPort }}" }
{{- if .Values.ml.enabled }}
- { name: XRULES_ML_URL, value: "http://{{ .Release.Name }}-ml:4600" }
{{- end }}
{{- if $url }}
- { name: XRULES_PUBLIC_URL, value: {{ $url | quote }} }
- { name: XRULES_PUBLIC_API_URL, value: "{{ $url }}/_studio" }
{{- end }}
{{- if .Values.strictSecrets }}
- { name: XRULES_STRICT_SECRETS, value: "true" }
{{- end }}
- { name: ADMIN_EMAIL, value: {{ .Values.admin.email | quote }} }
{{- with .Values.llm.baseUrl }}
- { name: LLM_BASE_URL, value: {{ . | quote }} }
{{- end }}
{{- with .Values.llm.model }}
- { name: LLM_MODEL, value: {{ . | quote }} }
{{- end }}
{{- if .Values.identity.enabled }}
- { name: SSO_ISSUER, value: "{{ $url }}/idp" }
- { name: SSO_CLIENT_ID, value: xrules-studio }
{{- else if .Values.sso.issuer }}
- { name: SSO_ISSUER, value: {{ .Values.sso.issuer | quote }} }
- { name: SSO_CLIENT_ID, value: {{ .Values.sso.clientId | quote }} }
{{- end }}
{{- with .Values.sso.label }}
- { name: SSO_LABEL, value: {{ . | quote }} }
{{- end }}
{{- range list "DATABASE_URL" "JWT_SECRET" "CONNECTION_ENC_KEY" }}
{{ include "xrules.fromSecret" (dict "root" $ "name" .) }}
{{- end }}
{{- range list "JWT_REFRESH_SECRET" "XRULES_SIGNING_KEY" "ADMIN_PASSWORD" "OPENAI_API_KEY" "ANTHROPIC_API_KEY" "LLM_API_KEY" "SSO_CLIENT_SECRET" }}
{{ include "xrules.fromSecret" (dict "root" $ "name" . "optional" true) }}
{{- end }}
{{- with .Values.backend.extraEnv }}
{{ toYaml . }}
{{- end }}
{{- end }}
