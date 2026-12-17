// Lifter profiles kept on this device (localStorage): a name, a height and saved compositions per lifter.
// No accounts and nothing uploaded. Without a lifter selected, the "guest" bucket is used.
// Pure logic (no DOM) so scripts/selftest.ts can test it with an in-memory storage.

/** The composer's raw state: the movement + start select values per slot, and the repeats. */
export type SavedSlots = { slots: { mv: string; st: string }[]; repeats: number };
export type Bucket = { heightCm: number; last: SavedSlots | null; saved: SavedSlots[] };
export type Lifter = Bucket & { id: string; name: string };
export type Store = { v: 1; current: string | null; lifters: Lifter[]; guest: Bucket };
export type KV = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export const KEY = 'liftwatch.profiles';
const OLD_KEY = 'liftwatch.composition'; // before 1.1.0: only the last composition was remembered
export const DEFAULT_HEIGHT = 178;
export const MAX_SAVED = 12;

const empty = (): Store => ({ v: 1, current: null, lifters: [], guest: { heightCm: DEFAULT_HEIGHT, last: null, saved: [] } });

function isSlots(x: unknown): x is SavedSlots {
  const s = x as SavedSlots;
  return !!s && Array.isArray(s.slots) && typeof s.repeats === 'number'
    && s.slots.every((p) => p && typeof p.mv === 'string' && typeof p.st === 'string');
}
const height = (x: unknown) => (typeof x === 'number' && x >= 100 && x <= 250 ? Math.round(x) : DEFAULT_HEIGHT);
function bucket(x: unknown): Bucket {
  const b = (x ?? {}) as Partial<Bucket>;
  return {
    heightCm: height(b.heightCm),
    last: isSlots(b.last) ? b.last : null,
    saved: Array.isArray(b.saved) ? b.saved.filter(isSlots).slice(0, MAX_SAVED) : [],
  };
}

/** Reads the store, moving over the pre-1.1.0 remembered composition. Never throws: bad data gives an empty store. */
export function load(kv: KV): Store {
  const s = empty();
  try {
    const raw = JSON.parse(kv.getItem(KEY) ?? 'null') as Partial<Store> | null;
    if (raw && raw.v === 1) {
      s.guest = bucket(raw.guest);
      s.lifters = (Array.isArray(raw.lifters) ? raw.lifters : [])
        .filter((l) => l && typeof l.id === 'string' && typeof l.name === 'string' && l.name.trim())
        .map((l) => ({ ...bucket(l), id: l.id, name: l.name.trim() }));
      s.current = s.lifters.some((l) => l.id === raw.current) ? raw.current! : null;
    }
  } catch { /* corrupt: start over */ }
  try {
    const old = JSON.parse(kv.getItem(OLD_KEY) ?? 'null');
    if (isSlots(old) && !s.guest.last) s.guest.last = old;
    kv.removeItem(OLD_KEY);
    save(kv, s);
  } catch { /* storage blocked */ }
  return s;
}

export function save(kv: KV, s: Store) {
  try { kv.setItem(KEY, JSON.stringify(s)); } catch { /* storage blocked or full */ }
}

/** The selected lifter, or the guest bucket. */
export const active = (s: Store): Bucket => s.lifters.find((l) => l.id === s.current) ?? s.guest;
export const currentLifter = (s: Store): Lifter | null => s.lifters.find((l) => l.id === s.current) ?? null;

/** Adds a lifter and selects them. They start from what is on screen now (height and composition). */
export function addLifter(s: Store, name: string, heightCm: number, last: SavedSlots | null, id = newId()): Lifter {
  const l: Lifter = { id, name: name.trim(), heightCm: height(heightCm), last, saved: [] };
  s.lifters.push(l);
  s.current = id;
  return l;
}

export function updateLifter(s: Store, id: string, name: string, heightCm: number) {
  const l = s.lifters.find((x) => x.id === id);
  if (!l) return;
  if (name.trim()) l.name = name.trim();
  l.heightCm = height(heightCm);
}

export function deleteLifter(s: Store, id: string) {
  s.lifters = s.lifters.filter((l) => l.id !== id);
  if (s.current === id) s.current = null;
}

/** Selects a lifter, or the guest with null. Unknown ids select the guest. */
export function select(s: Store, id: string | null) {
  s.current = s.lifters.some((l) => l.id === id) ? id : null;
}

/** Saves a composition for the active bucket unless one with the same key is already there. Returns whether it was added. */
export function addSaved(s: Store, c: SavedSlots, key: (c: SavedSlots) => string): boolean {
  const b = active(s);
  const k = key(c);
  if (b.saved.some((x) => key(x) === k) || b.saved.length >= MAX_SAVED) return false;
  b.saved.push(structuredClone(c));
  return true;
}

export function removeSaved(s: Store, index: number) {
  active(s).saved.splice(index, 1);
}

function newId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `l${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}
