<script setup lang="ts">
/**
 * The one tooltip for the whole app (mounted once in app.vue). Any element with `data-tip="Label"` (and optionally
 * `data-shortcut="⇧Z"`) shows it on hover after a short delay — no component per element, so it's free on the
 * timeline's hundreds of keys and clips. Replaces native `title` tooltips (wrong style, slow, no shortcut).
 *
 * Moving from one tipped element to another while a tip is showing switches instantly (like a menu bar).
 */
type Tip = { label: string; shortcut: string | null; x: number; y: number; below: boolean };

const tip = ref<Tip | null>(null);
const box = ref<HTMLElement | null>(null);
const DELAY = 450;
let timer: ReturnType<typeof setTimeout> | null = null;
let target: HTMLElement | null = null;
let warmUntil = 0;

function clear() {
  if (timer) clearTimeout(timer);
  timer = null;
}
function hide() {
  clear();
  if (tip.value) warmUntil = performance.now() + 400;
  tip.value = null;
  target = null;
}
function show(el: HTMLElement) {
  const label = el.dataset.tip?.trim();
  if (!label || !el.isConnected) return;
  // `display: contents` wrappers (UiTooltip) have no box: measure their first child.
  const r = (getComputedStyle(el).display === "contents" ? el.firstElementChild ?? el : el).getBoundingClientRect();
  // Below the element unless that runs off the screen (then above).
  const below = r.bottom + 40 < window.innerHeight;
  tip.value = { label, shortcut: el.dataset.shortcut?.trim() || null, x: r.left + r.width / 2, y: below ? r.bottom + 4 : r.top - 4, below };
  void nextTick(() => {
    // Keep it inside the window horizontally.
    const b = box.value;
    if (!b || !tip.value) return;
    const w = b.offsetWidth;
    const x = Math.min(window.innerWidth - 8 - w / 2, Math.max(8 + w / 2, tip.value.x));
    if (x !== tip.value.x) tip.value = { ...tip.value, x };
  });
}

function onOver(e: PointerEvent) {
  if (e.pointerType === "touch") return;
  const el = (e.target as Element | null)?.closest?.("[data-tip]") as HTMLElement | null;
  if (el === target) return;
  clear();
  target = el;
  if (!el) {
    if (tip.value) hide();
    return;
  }
  // A tip was just showing: switch at once.
  if (tip.value || performance.now() < warmUntil) show(el);
  else timer = setTimeout(() => target === el && show(el), DELAY);
}
function onLeaveWindow(e: PointerEvent) {
  if (!e.relatedTarget) hide();
}

onMounted(() => {
  document.addEventListener("pointerover", onOver, { passive: true });
  document.addEventListener("pointerout", onLeaveWindow, { passive: true });
  // Any interaction dismisses (a drag shouldn't drag a tooltip along).
  for (const ev of ["pointerdown", "keydown", "wheel"]) document.addEventListener(ev, hide, { passive: true, capture: true });
  window.addEventListener("blur", hide);
});
onBeforeUnmount(() => {
  document.removeEventListener("pointerover", onOver);
  document.removeEventListener("pointerout", onLeaveWindow);
  for (const ev of ["pointerdown", "keydown", "wheel"]) document.removeEventListener(ev, hide, { capture: true });
  window.removeEventListener("blur", hide);
  clear();
});
</script>

<template>
  <Teleport to="body">
    <div
      v-if="tip"
      ref="box"
      data-ui="studio"
      role="tooltip"
      class="pointer-events-none fixed z-[2000] flex max-w-[360px] items-center gap-[6px] rounded-[var(--s-r-ctl)] bg-[var(--s-band)] px-[6px] py-[3px] text-[11px] leading-[15px] text-[var(--s-txt)] shadow-[0_0_0_1px_var(--s-edge),0_4px_12px_#0008]"
      :style="{ left: `${tip.x}px`, top: `${tip.y}px`, transform: `translate(-50%, ${tip.below ? '0' : '-100%'})` }"
    >
      <span class="whitespace-pre-line">{{ tip.label }}</span>
      <kbd
        v-if="tip.shortcut"
        class="s-num inline-flex h-[15px] min-w-[15px] shrink-0 items-center justify-center rounded-[2px] bg-[var(--s-inset)] px-[3px] font-[inherit] text-[10px] text-[var(--s-dim)] shadow-[inset_0_0_0_1px_var(--s-edge)]"
      >{{ tip.shortcut }}</kbd>
    </div>
  </Teleport>
</template>
