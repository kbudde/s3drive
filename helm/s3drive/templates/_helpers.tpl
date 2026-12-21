{{/*
Expand the name of the chart.
*/}}
{{- define "s3drive.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" }}
{{- end }}

{{/*
Create a default fully qualified app name.
*/}}
{{- define "s3drive.fullname" -}}
{{- if .Values.fullnameOverride }}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- $name := default .Chart.Name .Values.nameOverride }}
{{- if contains $name .Release.Name }}
{{- .Release.Name | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- printf "%s-%s" .Release.Name $name | trunc 63 | trimSuffix "-" }}
{{- end }}
{{- end }}
{{- end }}

{{/*
Chart label value.
*/}}
{{- define "s3drive.chart" -}}
{{- printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" }}
{{- end }}

{{/*
Common labels.
*/}}
{{- define "s3drive.labels" -}}
helm.sh/chart: {{ include "s3drive.chart" . }}
{{ include "s3drive.selectorLabels" . }}
{{- if .Chart.AppVersion }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
{{- end }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end }}

{{/*
Selector labels.
*/}}
{{- define "s3drive.selectorLabels" -}}
app.kubernetes.io/name: {{ include "s3drive.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end }}

{{/*
Service account name.
*/}}
{{- define "s3drive.serviceAccountName" -}}
{{- if .Values.serviceAccount.create }}
{{- default (include "s3drive.fullname" .) .Values.serviceAccount.name }}
{{- else }}
{{- default "default" .Values.serviceAccount.name }}
{{- end }}
{{- end }}

{{/*
Name of the S3 credentials Secret.
*/}}
{{- define "s3drive.credentialsSecretName" -}}
{{- if .Values.s3drive.credentialsSecretName }}
{{- .Values.s3drive.credentialsSecretName }}
{{- else }}
{{- include "s3drive.fullname" . }}
{{- end }}
{{- end }}

{{/*
PVC name.
*/}}
{{- define "s3drive.pvcName" -}}
{{- include "s3drive.fullname" . }}
{{- end }}
