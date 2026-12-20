/** Custom live effects library, kept in this browser (and in backups). */
import { useSyncExternalStore } from 'react';
import { EXAMPLE_EFFECT, type CustomEffect } from '../protocol/effectDesigner';

const KEY = 'mk75.effects.v1';

/** Shape check for stored or imported effects. */
export const isEffectList = (v: unknown): v is CustomEffect[] =>
  Array.isArray(v) && v.every((e) => e && typeof e.id === 'string' && typeof e.name === 'string' && Array.isArray(e.layers));

function load(): CustomEffect[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || 'null');
    return isEffectList(v) && v.length ? v : [structuredClone(EXAMPLE_EFFECT)];
  } catch {
    return [structuredClone(EXAMPLE_EFFECT)];
  }
}

let effects: CustomEffect[] = load();
const subs = new Set<() => void>();
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let pendingEffects: CustomEffect[] | null = null;

function persist(next: CustomEffect[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* ignore */
  }
}

function flush() {
  if (saveTimer !== null) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  if (pendingEffects !== null) {
    const next = pendingEffects;
    pendingEffects = null;
    persist(next);
  }
}

function set(next: CustomEffect[]) {
  if (saveTimer !== null) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  pendingEffects = null;
  effects = next;
  persist(next);
  subs.forEach((f) => f());
}

function saveSoon(next: CustomEffect[]) {
  effects = next;
  subs.forEach((f) => f());
  pendingEffects = next;
  if (saveTimer !== null) clearTimeout(saveTimer);
  saveTimer = setTimeout(flush, 250);
}

export const effectStore = {
  get: () => effects,
  subscribe(f: () => void) {
    subs.add(f);
    return () => subs.delete(f);
  },
  upsert(e: CustomEffect) {
    saveSoon(effects.some((x) => x.id === e.id) ? effects.map((x) => (x.id === e.id ? e : x)) : [...effects, e]);
  },
  remove(id: string) {
    const next = effects.filter((e) => e.id !== id);
    set(next.length ? next : [structuredClone(EXAMPLE_EFFECT)]);
  },
  replaceAll(list: CustomEffect[]) {
    set(list.length ? list : [structuredClone(EXAMPLE_EFFECT)]);
  },
  flush,
};

export function useEffects() {
  return useSyncExternalStore(effectStore.subscribe, effectStore.get);
}
