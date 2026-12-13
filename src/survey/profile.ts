import type { Folder } from './walk.js';

/** What a folder's files are like: their types, and when they were last changed. */
export interface Profile {
  /** By extension ('' is none): how many files, and their bytes. */
  types: Map<string, { files: number; bytes: number }>;
  /** Files by the month they were last modified, as months since year 0 in local time. */
  months: Map<number, number>;
}

export const monthOf = (ms: number) => { const d = new Date(ms); return d.getFullYear() * 12 + d.getMonth(); };
export const monthName = (month: number) => `${Math.floor(month / 12)}-${String(month % 12 + 1).padStart(2, '0')}`;

/** The loose files directly in a folder, or everything in a bundle. */
export function own(folder: Folder): Profile {
  return {
    types: new Map(folder.ownTypes.map(([type, files, bytes]) => [type, { files, bytes }])),
    months: new Map(folder.ownMonths),
  };
}

const memo = new WeakMap<Folder, Profile>();
/** Everything in a folder, at any depth. Worked out once per folder, then remembered. */
export function profile(folder: Folder): Profile {
  const known = memo.get(folder);
  if (known) return known;
  const all = own(folder);
  for (const child of folder.children) {
    const inside = profile(child);
    for (const [type, { files, bytes }] of inside.types) {
      const sum = all.types.get(type);
      all.types.set(type, sum ? { files: sum.files + files, bytes: sum.bytes + bytes } : { files, bytes });
    }
    for (const [month, files] of inside.months) all.months.set(month, (all.months.get(month) ?? 0) + files);
  }
  memo.set(folder, all);
  return all;
}
