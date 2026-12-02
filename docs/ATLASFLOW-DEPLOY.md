# Atlasflow deploy: checklist (prepared 2026-12-02, nothing deployed)

## State
- Project `shader-lab` on Atlasflow: Dockerfile build, `main` → production, 1 small replica.
- **Live**: https://shader-lab-aaron-5464900e.atlasflow.dev runs `92938c5` (Nov 25). Every deploy after it failed.
- Causes found and fixed on `feat/scene-model-v2` (local `docker build` + container smoke test pass):
  1. Dockerfile copied only 3 workspace manifests → `bun install --frozen-lockfile` failed once `apps/desktop`
     existed (`724e7cf`).
  2. `bunx nuxt` fetched a separate nuxt that couldn't see `@nuxt/kit` (`724e7cf`).
  3. `.dockerignore` only excluded the root `node_modules`; nested macOS installs overwrote the image's (`724e7cf`).
  4. The app extended the Dokedu UI layer from a local folder outside the repo → dropped, foundation CSS copied in
     (`19381cb`).
  5. `trustedDependencies: ["electron"]` replaced bun's defaults → `gl` (OG images) never compiled (`19381cb`).
- Env vars already set on production (names only): `NUXT_AWS_*` (S3, custom endpoint), `NUXT_DSN` (database),
  `NUXT_OAUTH_GOOGLE_CLIENT_ID/SECRET`, `NUXT_SESSION_PASSWORD`. No build variables.
- Database: no migrations changed since the live commit (`server/database/migrations`), so a deploy runs no new
  schema change (migrations run on boot).

## Hosted mode vs local mode (important)
The branch's new features (scene documents, presets, sound packs, project folders) are **local mode** (projects as
folders). Production runs **database mode** (`NUXT_DSN`). In database mode the editor works on comps stored in the
database; scene docs / presets / the Sounds library don't exist there yet. Deploying the branch as is = the current
hosted app with the new editor UI, not the new project model. The hosted workspace plan (docs/HOSTED-WORKSPACE.md)
is what brings those online.

## Steps (when Aaron says go)
1. **Preview environment for the branch** (doesn't touch production):
   `atlasflow projects environments create --project shader-lab --slug scene-model-v2 --branch feat/scene-model-v2`
   then copy the env vars (values) from production in the dashboard — **but point `NUXT_DSN` at a separate database**
   (a copy or a fresh PlanetScale Postgres), never the production one from a preview.
   `atlasflow deployments create --project shader-lab --environment scene-model-v2`
2. Check the preview: `/` returns 200 (health check), log in with Google, open / save a comp, export a still, OG image
   (`/api/og/...`, needs the `gl` binding).
3. Merge `feat/scene-model-v2` → `main` → production deploys from `main` (or `atlasflow deployments create`).
4. Later (hosted workspace): PlanetScale Postgres (`NUXT_DSN`), Hetzner S3 (`NUXT_AWS_*` already shaped for a custom
   endpoint), WebSockets for presence (Atlasflow's HTTPS load balancer passes them).

## Open for Aaron
- Which database for the preview: copy of production, or fresh (PlanetScale)?
- OK to merge the branch into `main` after the preview looks right?
- The CLI (v0.6.0) has no `deploy --config` yet although the docs describe it (`.config/atlasflow/*.yaml`); the
  per-environment flow above is what this CLI can do.
