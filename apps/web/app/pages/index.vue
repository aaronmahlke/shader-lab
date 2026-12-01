<script setup lang="ts">
import type { ProjectWithCompositions, ShaderDoc } from "#shared/types/project";
useHead({ title: "Shader Lab" });

const { data: projects, refresh: refreshProjects } =
  await useFetch<ProjectWithCompositions[]>("/api/projects");

async function deleteProject(id: string) {
  await $fetch(`/api/projects/${id}`, { method: "DELETE" });
  await refreshProjects();
}

async function renameProject(id: string, name: string) {
  await $fetch(`/api/projects/${id}`, { method: "PATCH", body: { name } });
  await refreshProjects();
}

async function duplicateProject(project: ProjectWithCompositions) {
  const [first, ...rest] = project.compositions;
  if (!first) return;
  // The project list carries no data payloads; pull each comp through the
  // legacy adapter and rebuild the project (POST /api/shaders creates
  // project + first comp, the rest are appended).
  const firstDoc = await $fetch<ShaderDoc>(`/api/shaders/${first.id}`);
  const created = await $fetch<ShaderDoc>("/api/shaders", {
    method: "POST",
    body: { name: `${project.name} Copy`, data: firstDoc.data },
  });
  if (first.name !== "Comp 1") {
    await $fetch(`/api/projects/${created.projectId}/compositions/${created.id}`, {
      method: "PATCH",
      body: { name: first.name },
    });
  }
  for (const comp of rest) {
    const doc = await $fetch<ShaderDoc>(`/api/shaders/${comp.id}`);
    await $fetch(`/api/projects/${created.projectId}/compositions`, {
      method: "POST",
      body: { name: comp.name, data: doc.data },
    });
  }
  await refreshProjects();
}

const isEmpty = computed(() => !projects.value?.length);

// Client-side filter over the loaded list (name match).
const query = ref("");
const visibleProjects = computed(() => {
  const q = query.value.trim().toLowerCase();
  const list = projects.value ?? [];
  return q ? list.filter((p) => p.name.toLowerCase().includes(q)) : list;
});

// Desktop app: real folders (native pickers). Hosted: unchanged.
const desktop = useDesktop();

async function openFromDesktop(action: "openProject" | "newProject") {
  const compId = await desktop.value?.[action]();
  if (compId) await navigateTo(`/shader/${compId}`);
}

// Local mode (browser or desktop): import a zipped project — button or drop.
const { data: localInfo } = await useFetch<{ local: boolean }>("/api/local/info");
const isLocal = computed(() => !!localInfo.value?.local);
const zipInput = ref<HTMLInputElement | null>(null);
const importing = ref(false);
const importError = ref("");
const zipDragging = ref(false);

async function importZip(file: File | undefined) {
  if (!file || importing.value) return;
  if (!/\.zip$/i.test(file.name)) {
    importError.value = "Pick a .zip file.";
    return;
  }
  importing.value = true;
  importError.value = "";
  try {
    const body = new FormData();
    body.append("file", file);
    const res = await $fetch<{ firstCompositionId: string | null }>("/api/local/import", { method: "POST", body });
    await refreshProjects();
    if (res.firstCompositionId) await navigateTo(`/shader/${res.firstCompositionId}`);
  } catch (err) {
    importError.value = (err as { data?: { statusMessage?: string } }).data?.statusMessage ?? "Import failed.";
  } finally {
    importing.value = false;
  }
}

function hasFiles(e: DragEvent) {
  return !!e.dataTransfer && [...e.dataTransfer.types].includes("Files");
}
function onDragOver(e: DragEvent) {
  if (!isLocal.value || !hasFiles(e)) return;
  e.preventDefault();
  zipDragging.value = true;
}
function onDrop(e: DragEvent) {
  if (!isLocal.value || !hasFiles(e)) return;
  e.preventDefault();
  zipDragging.value = false;
  void importZip([...(e.dataTransfer?.files ?? [])].find((f) => /\.zip$/i.test(f.name)) ?? e.dataTransfer?.files[0]);
}
</script>

<template>
  <div
    data-ui="studio"
    class="relative flex h-dvh flex-col gap-[2px] overflow-hidden bg-[var(--s-frame)] px-[10px] pb-[10px]"
    @dragover="onDragOver"
    @dragleave.self="zipDragging = false"
    @drop="onDrop"
  >
    <div
      v-if="zipDragging || importing"
      class="pointer-events-none fixed inset-[10px] z-50 flex items-center justify-center rounded-[var(--s-r)] bg-black/60 text-[var(--s-bright)] shadow-[inset_0_0_0_1px_var(--s-accent)]"
    >
      {{ importing ? "Importing project…" : "Drop a project .zip to import it" }}
    </div>
    <input
      ref="zipInput"
      type="file"
      accept=".zip,application/zip"
      class="hidden"
      @change="importZip(($event.target as HTMLInputElement).files?.[0]); ($event.target as HTMLInputElement).value = ''"
    />

    <!-- Top bar (same structure as the editor's) -->
    <header class="flex h-[32px] shrink-0 items-center gap-[2px] px-[2px]">
      <span class="flex h-[18px] w-[24px] items-center justify-center bg-[var(--s-tile)]" aria-hidden="true">
        <span class="flex h-[10px] w-[12px] gap-[2px]"><i class="flex-1 bg-[var(--s-accent)]" /><i class="flex-1 bg-[var(--s-accent)]" /></span>
      </span>
      <h1 class="flex h-[18px] items-center bg-[var(--s-tile)] px-[7px] text-[var(--s-bright)] select-none">Shader Lab</h1>
      <div class="flex-1" />
      <span v-if="importError" class="px-[6px] text-[var(--s-danger)]">{{ importError }}</span>
      <StudioButton v-if="isLocal" variant="tile" class="!h-[18px]" :disabled="importing" @click="zipInput?.click()">
        <svg viewBox="0 0 12 12" width="12" height="12" fill="none" aria-hidden="true">
          <path d="M6 1.5v6M3.5 5 6 7.5 8.5 5M1.5 7v3.5h9V7" stroke="currentColor" stroke-width="1" stroke-linecap="square" />
        </svg>
        Import zip…
      </StudioButton>
      <template v-if="desktop">
        <StudioButton variant="tile" class="!h-[18px]" @click="openFromDesktop('openProject')">
          <StudioIcon name="folder" /> Open…
        </StudioButton>
        <StudioButton variant="tile" active class="!h-[18px]" @click="openFromDesktop('newProject')">
          <StudioIcon name="plus" /> New project
        </StudioButton>
      </template>
      <template v-else>
        <DashboardNewMenu />
        <span class="w-[8px] shrink-0" />
        <DashboardUserMenu />
      </template>
    </header>

    <!-- Project browser -->
    <main class="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[var(--s-r)] bg-[var(--s-tile)]">
      <div class="flex h-[var(--s-row)] shrink-0 items-center gap-[6px] bg-[var(--s-band)] pr-[2px] pl-[6px]">
        <span>Projects</span>
        <span v-if="!isEmpty" class="s-num text-[var(--s-dim)]">{{ projects?.length }}</span>
        <span class="flex-1" />
        <StudioInput v-if="!isEmpty" v-model="query" placeholder="Search" class="w-[180px]">
          <template #leading><StudioIcon name="search" /></template>
        </StudioInput>
      </div>

      <div v-if="isEmpty" class="flex flex-1 flex-col items-center justify-center gap-[10px] select-none">
        <span class="flex size-[40px] items-center justify-center rounded-[var(--s-r)] bg-[var(--s-inset)] text-[var(--s-dim)] shadow-[inset_0_0_0_1px_var(--s-edge)] [&>svg]:size-[18px]">
          <StudioIcon name="comp" />
        </span>
        <div class="flex flex-col items-center gap-[2px]">
          <p class="text-[var(--s-bright)]">{{ desktop ? "No projects yet" : "No compositions yet" }}</p>
          <p class="text-[var(--s-dim)]">
            {{ desktop ? "Create a project folder or open an existing one." : "Create your first one to get started." }}
          </p>
        </div>
        <div class="flex gap-[3px]">
          <StudioButton v-if="desktop" @click="openFromDesktop('openProject')">Open…</StudioButton>
          <StudioButton
            active
            @click="desktop ? openFromDesktop('newProject') : navigateTo({ path: '/shader', query: { preset: 'blank' } })"
          >
            <StudioIcon name="plus" /> {{ desktop ? "New project" : "New composition" }}
          </StudioButton>
        </div>
        <p v-if="isLocal" class="text-[var(--s-dim)]">or drop a project .zip here</p>
      </div>

      <div v-else class="min-h-0 flex-1 overflow-y-auto p-[8px]">
        <div class="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-[8px]">
          <DashboardShaderCard
            v-for="project in visibleProjects"
            :key="project.id"
            :id="project.compositions[0]?.id ?? project.id"
            :name="project.name"
            :thumbnail-url="project.compositions[0]?.thumbnailUrl ?? null"
            :updated-at="project.updatedAt"
            :comp-count="project.compositions.length"
            @delete="deleteProject(project.id)"
            @duplicate="duplicateProject(project)"
            @rename="renameProject(project.id, $event)"
          />
        </div>
        <p v-if="!visibleProjects.length" class="py-[24px] text-center text-[var(--s-dim)]">No projects match “{{ query }}”.</p>
      </div>
    </main>
  </div>
</template>
