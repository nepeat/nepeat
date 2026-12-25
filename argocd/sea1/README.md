# Apps on sea1

ArgoCD on the sea1 cluster deploys every folder in this directory. The configuration is [argocd/projects/nepeat.yaml](https://github.com/general-programming/megarepo/blob/main/argocd/projects/nepeat.yaml) in megarepo.

The folder `<app>` becomes an Application called `nepeat-<app>`, deployed to the namespace `nepeat-<app>`. A merge to `master` is live a few minutes later. ArgoCD also reverts manual changes on the cluster.

## Adding an app

1. In megarepo, prepare what the app may not create itself. Merge this first: ArgoCD gives up on a failed deploy after a few minutes and only tries again on the next commit here.
   - Register the namespace `nepeat-<app>` in `argocd/apps/infra/namespace/sea1/`.
   - If the app reads Vault, add a ServiceAccount and a `VaultAuth` in `argocd/apps/infra/vault/sea1/`, with a Vault role that reads only the app's own path. Copy `nepeat-binventory.yaml` there. Do not add a `vso-auth` ServiceAccount: it can read the secrets of every app.
   - If the app is public, allow Traefik to reach its pods in `argocd/apps/infra/traefik/sea1/proxy-networkpolicy.yaml`.
2. Here, add a folder with a `kustomization.yaml` that lists the app's manifests:

   ```
   argocd/sea1/<app>/
     kustomization.yaml
     deployment.yaml
     service.yaml
   ```

3. Check that it renders with `kustomize build --enable-helm argocd/sea1/<app>`.

Leave `namespace` out of the manifests, or set it to `nepeat-<app>`.

## What an app can contain

The project only allows the kinds listed in `nepeat.yaml`, in namespaces that start with `nepeat-`. If a manifest uses anything else, the whole app fails to sync and the error names the kind. To allow another kind, add it there.

This repository is public, so do not commit secrets. Put them in Vault and add a `VaultStaticSecret` that names the app's `VaultAuth` in `vaultAuthRef`.

## Removing an app

Deleting the folder deletes the app and its volumes, including the data. To keep a volume, add this to its PersistentVolumeClaim before you delete anything:

```yaml
metadata:
  annotations:
    argocd.argoproj.io/sync-options: Prune=false,Delete=false
```
