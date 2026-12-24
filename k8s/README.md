# XRules on Kubernetes without Helm

The Helm chart in `deploy/helm/xrules` is the shorter way: it makes the secrets and has a value for everything below. These
files are for clusters where plain manifests are wanted (Kustomize, part of `kubectl`). Both are described in
[docs/deployment/docker.md](../docs/deployment/docker.md).

```
k8s/
├── create-secret.sh        makes the Secrets, once, with values of their own
├── base/                   PostgreSQL, engine, model service, API, Studio, ingress
├── components/identity/    sign-in for several applications (optional)
├── overlays/               development, staging, production: host, images, copies
└── monitoring/             Prometheus and Grafana (optional, on their own)
```

## Install

Needs Kubernetes 1.23 or later, `kubectl` 1.23 or later, ingress-nginx, and a certificate in the Secret `xrules-tls`.

1. Build the images in `deploy/docker` and push them to your registry. Leave `NEXT_PUBLIC_BACKEND_URL` of the Studio as it is.
2. In your overlay, set the host (two places) and `images`.
3. Make the Secrets. Without this step the pods wait with "secret not found":

   ```bash
   k8s/create-secret.sh xrules-production
   ```

4. Look at the result, then apply it:

   ```bash
   kubectl kustomize k8s/overlays/production
   kubectl apply -k k8s/overlays/production
   ```

The first administrator is `ADMIN_EMAIL` in `base/configmap.yaml`; the password is in the Secret `xrules-secrets`, key
`ADMIN_PASSWORD`. Change it after the first sign-in.

| Part | Port | Health |
|---|---|---|
| postgres | 5432 | `pg_isready` |
| xrules-engine | 50051 (HTTP), 50060 (gRPC) | `/api/v1/health` |
| xrules-ml | 4600 | `/health` |
| xrules-api | 4000 | `/health` |
| xrules-studio | 3000 | `/login` |
| xrules-identity | 4700 | `/healthz` |

## Upgrade

Make a copy of the database, change the tag of the images and apply again. The first container of an API pod (`database`)
brings the tables up to the new version before the API starts; pods that start together wait for each other. If it fails, the
old pods stay: `kubectl -n <namespace> logs deploy/xrules-api -c database` says why.

## Coming from the manifests before this version

Those did not start (ports, health addresses and image names were wrong), and they wrote example passwords into the cluster.
Nothing of them is taken over: remove them, with their `xrules-secrets`, and install as above.

## Monitoring

`monitoring/` stays separate. Grafana takes its administrator from a Secret that you make first, and does not start without it:

```bash
openssl rand -hex 16 | tr -d '\n' | kubectl -n xrules create secret generic grafana-secrets \
  --from-literal=admin-user=admin --from-file=admin-password=/dev/stdin
kubectl apply -f k8s/monitoring/prometheus -f k8s/monitoring/grafana
```
