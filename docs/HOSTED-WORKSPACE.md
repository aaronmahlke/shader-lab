# Hosted workspace: plan (draft for sign-off)

Status: **draft, 2026-12-02**. Replaces "CLI first, nothing hosted" (docs/CLOUD-AGENTS.md §0) for storage and
collaboration. Rendering stays in the browser / CLI as today.

Why: teams need **one source of truth** (several people and agents on the same project) and **Figma-style team
libraries** (text cards, backgrounds, presets, sounds) so nobody builds the same text card twice. Local folders can't
do either.

## 1. What lives where

- **Server = source of truth**: workspaces, members, projects, compositions (scene documents), assets, sounds,
  libraries, rendered frames.
- **Client = cache**: every opened project, its assets, sounds and rendered frames stay in browser storage
  (IndexedDB / OPFS). Offline you keep working; changes sync when you're back.
- **Desktop app** (optional): the same cache on disk + native file import. No more "projects are folders".

## 2. Data model (Postgres, extends today's schema)

- `workspaces` (team) · `members` (user, workspace, role: owner / editor / viewer)
- `projects` (workspace, name) · `compositions` (project, scene document JSON, thumbnail) — as today, plus `workspaceId`.
- `assets` (project or library, content hash, type, size, storage key): images, video, fonts, components (`.vue`
  source + its built bundle). Files in object storage (S3-compatible), **content-addressed** (same file = stored once).
- `libraries` (workspace, name, published version) · `library_versions` (immutable snapshot: comps, presets,
  sound packs, assets by hash, changelog).
- `library_subscriptions` (project, library, pinned version).
- `frames` (render-state key, frame index, storage key): the shared render cache (see §6).

## 3. Libraries (Figma team libraries)

- A library is a project marked **library**. **Publish** creates an immutable version (+ a note on what changed).
- Projects **enable** libraries (workspace default list + per project). Contents:
  - **Compositions with props** (text cards, lower thirds, logo stings, transitions): drag in → a precomp
    *instance*; its exposed props (text, image, color, numbers — already built: "Expose as prop") are set per
    instance.
  - **Background / shader looks**: compositions too (a mesh, a grain, a gradient set up nicely).
  - **Presets**: effect stacks, text animators, text styles, camera moves. Save from the inspector, drag onto a layer.
  - **Sounds**: packs by role ("click", "soft whoosh", "music bed"), as decided in CLOUD-AGENTS.md §2.
- **Updates like Figma**: a project uses a *pinned* version. New version → "Updates available" → preview → accept
  (all or per item). A library change never silently changes a finished film.
- Instances can **detach** (become a normal precomp in the project).
- Agents use the same entries: `shaderlab library list|show|use`, scenes reference `lib:<library>/<item>`.

## 4. Collaboration

- Phase 1: **presence** (who's in the project / comp, their playhead) + **live updates** on save. Saves are diffs
  merged 3-way on the server (what the editor already does with scene documents), last writer wins per property.
- Later: real-time co-editing per property (CRDT) if phase 1 isn't enough.
- **Comments / review** on frames and times (exists in parts) become shared.

## 5. Agents

- Agents authenticate with a **workspace API key** (scoped: projects, read/write, render targets — CLOUD-AGENTS.md §1).
- CLI works on a **working copy**: `shaderlab pull <project>` → edit the scene JSON → `shaderlab push` (3-way merge,
  conflicts reported per path). `check / still / clip / render / qa` run against the working copy as today.
- Agent pushes appear live in open editors (same as a teammate's save).
- MCP server later = the same API.

## 6. Rendered frames: render once

- Frames are keyed by their **render state** (the content hash the RAM preview already uses per comp / per layer
  time range). Same key = same pixels, whoever renders.
- Local: browser storage (today). Shared: after a frame is rendered it's uploaded (background, idle, compressed);
  a teammate, export or the agent with the same key **downloads instead of rendering**. Edits re-render only the
  time ranges they touch (already how the cache invalidates).
- Retention: per workspace quota, least recently used goes first.

## 7. Auth & permissions

- Google login exists (users table). Add email magic link. Workspaces + roles; project-level sharing (view link,
  edit invite). Viewer = watch + comment.

## 8. Migration

- Import a local project folder (today's format: shaderlab.json, scenes/*.json, components/, assets/) into a
  workspace — the zip import path, extended. Atlasflow previews + Kit test first.
- Assets (sounds, media, fonts): uploaded files are **shared with the workspace** like any other file, no reference
  system. Upload / first publish shows a one-time note: "Assets you add are shared with everyone in this workspace —
  make sure you have the rights to share them." Rights are the uploader's responsibility (also in the terms).

## 9. Rollout

1. Workspace + members + hosted projects/comps/assets (object storage), local cache, import from folders.
2. CLI pull / push + API keys (agents on the hosted project).
3. Libraries: publish / enable / instances with props / updates. Presets. Then sound packs.
4. Presence + live updates. Shared render cache.
5. Desktop app as cache / offline.

## Decided

- **Hosting**: app on Atlasflow, **Postgres on PlanetScale**, **object storage on Hetzner** (S3-compatible).
- **Library assets**: **referenced** (by hash, pinned with the library version) **unless the instance is detached** —
  detaching copies them into the project.
- **Pricing**: later, not needed for the first test.

## Open questions

- Component code in libraries: built where (server bundles `.vue` on save/publish?), and how much to trust it (it's
  a teammate's code running in every viewer's browser). Proposal: server builds on save; trust workspace members
  for now; isolate in a sandboxed iframe later.
