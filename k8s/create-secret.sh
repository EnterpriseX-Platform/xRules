#!/usr/bin/env bash
# Makes the Secret xrules-secrets in a namespace, once, with values of its own. One that is there is left alone.
#
#   k8s/create-secret.sh xrules-production                      uses the cluster kubectl points at
#   k8s/create-secret.sh xrules-production --identity           also xrules-identity-secrets, for components/identity
#   DATABASE_URL=postgresql://… k8s/create-secret.sh …          a database of your own instead of postgres.yaml
#
# The values go to the cluster through a pipe: they are not shown, not written to a file and not on a command line.
# The same Secret works with the Helm chart (existingSecret: xrules-secrets) when DATABASE_URL names its database.
set -euo pipefail

err() { printf '%s\n' "$*" >&2; exit 1; }
random() { openssl rand -hex "$1"; }

NAMESPACE="${1:-}"
[[ "$NAMESPACE" =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?$ ]] || err "Use: $0 <namespace> [--identity]"
case "${2:-}" in "") identity="" ;; --identity) identity=1 ;; *) err "Use: $0 <namespace> [--identity]" ;; esac
command -v kubectl >/dev/null 2>&1 || err "kubectl not found"
command -v openssl >/dev/null 2>&1 || err "openssl not found (it makes the secrets)"

printf 'Cluster: %s, namespace: %s\n' "$(kubectl config current-context)" "$NAMESPACE"
if [ -z "$(kubectl get namespace "$NAMESPACE" --ignore-not-found -o name)" ]; then kubectl create namespace "$NAMESPACE"; fi

there() { [ -n "$(kubectl -n "$NAMESPACE" get secret "$1" --ignore-not-found -o name)" ]; }
# "create" refuses a Secret that is there, so nothing is ever written over
secret() { { printf 'apiVersion: v1\nkind: Secret\nmetadata: { name: %s }\ntype: Opaque\nstringData:\n' "$1"; cat; } | kubectl -n "$NAMESPACE" create -f -; }
line() { printf '  %s: "%s"\n' "$1" "$2"; }

if there xrules-secrets; then
  echo "xrules-secrets is there already: left alone"
else
  password="$(random 32)"
  url="${DATABASE_URL:-postgresql://xrules:$password@postgres:5432/xrulesdb}"
  case "$url" in *\"*|*\\*) err "DATABASE_URL must have quotes and backslashes written as %22 and %5C" ;; esac
  {
    line POSTGRES_PASSWORD "$password"
    line DATABASE_URL "$url"
    line JWT_SECRET "$(random 32)"
    line JWT_REFRESH_SECRET "$(random 32)"
    line CONNECTION_ENC_KEY "$(random 32)"
    line ADMIN_PASSWORD "$(random 12)"
  } | secret xrules-secrets
  echo "Keep a copy of xrules-secrets in a safe place: without its CONNECTION_ENC_KEY the stored passwords cannot be read"
fi

if [ -n "$identity" ]; then
  if there xrules-identity-secrets; then
    echo "xrules-identity-secrets is there already: left alone"
  else
    {
      line IDP_CLIENT_SECRET "$(random 32)"
      line IDP_COOKIE_KEYS "$(random 32)"
      line IDP_STORE_KEY "$(random 32)"
      printf '  IDP_SIGNING_KEY: |\n'
      openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:3072 2>/dev/null | sed 's/^/    /'
    } | secret xrules-identity-secrets
  fi
fi
