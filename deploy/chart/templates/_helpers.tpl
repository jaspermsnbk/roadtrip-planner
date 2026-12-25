{{- define "roadtrip.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" }}
{{- end }}

{{/* Short enough that the longest component suffix still fits in 63 characters. */}}
{{- define "roadtrip.fullname" -}}
{{- if .Values.fullnameOverride }}
{{- .Values.fullnameOverride | trunc 52 | trimSuffix "-" }}
{{- else }}
{{- $name := default .Chart.Name .Values.nameOverride }}
{{- if contains $name .Release.Name }}
{{- .Release.Name | trunc 52 | trimSuffix "-" }}
{{- else }}
{{- printf "%s-%s" .Release.Name $name | trunc 52 | trimSuffix "-" }}
{{- end }}
{{- end }}
{{- end }}

{{/* The helpers below take (list $ "component"). */}}
{{- define "roadtrip.componentName" -}}
{{- printf "%s-%s" (include "roadtrip.fullname" (index . 0)) (index . 1) }}
{{- end }}

{{- define "roadtrip.selectorLabels" -}}
{{- $root := index . 0 -}}
app.kubernetes.io/name: {{ include "roadtrip.name" $root }}
app.kubernetes.io/instance: {{ $root.Release.Name }}
app.kubernetes.io/component: {{ index . 1 }}
{{- end }}

{{- define "roadtrip.labels" -}}
{{- $root := index . 0 -}}
helm.sh/chart: {{ printf "%s-%s" $root.Chart.Name $root.Chart.Version | replace "+" "_" }}
{{ include "roadtrip.selectorLabels" . }}
app.kubernetes.io/version: {{ $root.Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ $root.Release.Service }}
{{- end }}

{{- define "roadtrip.publicUrl" -}}
{{- if .Values.publicUrl }}
{{- .Values.publicUrl | trimSuffix "/" }}
{{- else if and .Values.ingress.enabled .Values.ingress.hosts }}
{{- printf "%s://%s" (ternary "https" "http" (not (empty .Values.ingress.tls))) (index .Values.ingress.hosts 0).host }}
{{- else }}
{{- "http://localhost:8080" }}
{{- end }}
{{- end }}

{{/* The server's upstreams: an external URL, else the in-cluster service, else empty (off). */}}
{{- define "roadtrip.routingUpstream" -}}
{{- if .Values.server.routingUrl }}
{{- .Values.server.routingUrl }}
{{- else if .Values.valhalla.enabled }}
{{- printf "http://%s:%v" (include "roadtrip.componentName" (list . "valhalla")) .Values.valhalla.service.port }}
{{- end }}
{{- end }}

{{- define "roadtrip.geocodingUpstream" -}}
{{- if .Values.server.geocodingUrl }}
{{- .Values.server.geocodingUrl }}
{{- else if .Values.photon.enabled }}
{{- printf "http://%s:%v" (include "roadtrip.componentName" (list . "photon")) .Values.photon.service.port }}
{{- end }}
{{- end }}

{{/* Pod settings shared by every component: (list $ .Values.<component>) */}}
{{- define "roadtrip.podSettings" -}}
{{- $root := index . 0 -}}
{{- $component := index . 1 -}}
# Service links would inject variables such as VALHALLA_PORT into the containers.
enableServiceLinks: false
automountServiceAccountToken: false
{{- with $root.Values.global.imagePullSecrets }}
imagePullSecrets:
  {{- toYaml . | nindent 2 }}
{{- end }}
{{- with $component.nodeSelector }}
nodeSelector:
  {{- toYaml . | nindent 2 }}
{{- end }}
{{- with $component.affinity }}
affinity:
  {{- toYaml . | nindent 2 }}
{{- end }}
{{- with $component.tolerations }}
tolerations:
  {{- toYaml . | nindent 2 }}
{{- end }}
{{- end }}

{{/* A data volume: a claim, or an emptyDir when persistence is off. (list $ "component" persistence) */}}
{{- define "roadtrip.dataVolume" -}}
{{- $persistence := index . 2 -}}
- name: data
{{- if $persistence.enabled }}
  persistentVolumeClaim:
    claimName: {{ $persistence.existingClaim | default (include "roadtrip.componentName" (list (index . 0) (index . 1))) }}
{{- else }}
  emptyDir: {}
{{- end }}
{{- end }}

{{/* A PersistentVolumeClaim: (list $ "component" persistence) */}}
{{- define "roadtrip.pvc" -}}
{{- $root := index . 0 -}}
{{- $persistence := index . 2 -}}
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: {{ include "roadtrip.componentName" (list $root (index . 1)) }}
  labels:
    {{- include "roadtrip.labels" (list $root (index . 1)) | nindent 4 }}
  {{- with $persistence.annotations }}
  annotations:
    {{- toYaml . | nindent 4 }}
  {{- end }}
spec:
  accessModes:
    {{- toYaml $persistence.accessModes | nindent 4 }}
  {{- with $persistence.storageClass | default $root.Values.global.storageClass }}
  storageClassName: {{ . | quote }}
  {{- end }}
  resources:
    requests:
      storage: {{ $persistence.size | quote }}
{{- end }}

{{/* A service: (list $ "component" port type) */}}
{{- define "roadtrip.service" -}}
{{- $root := index . 0 -}}
{{- $component := index . 1 -}}
apiVersion: v1
kind: Service
metadata:
  name: {{ include "roadtrip.componentName" (list $root $component) }}
  labels:
    {{- include "roadtrip.labels" (list $root $component) | nindent 4 }}
spec:
  type: {{ index . 3 }}
  ports:
    - name: http
      port: {{ index . 2 }}
      targetPort: http
  selector:
    {{- include "roadtrip.selectorLabels" (list $root $component) | nindent 4 }}
{{- end }}
