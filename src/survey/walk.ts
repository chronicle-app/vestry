import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readFile, readdir, rename, rm } from 'node:fs/promises';
import { dirname, join, sep } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { monthOf, profile } from './profile.js';

/**
 * What a tile is. Bundles and other drives are single tiles: their insides
 * aren't drawn.
 */
export type Kind = 'folder' | 'bundle' | 'mount' | 'unreadable';

/** A folder as the walk saw it: its size with everything inside, and its own loose files. */
export interface Folder {
  name: string; path: string; kind: Kind; parent?: Folder;
  /** Bytes, files, and folders inside it, at any depth. */
  bytes: number; files: number; folders: number;
  /** The files directly in it, which the map draws as one tile. */
  ownBytes: number; ownFiles: number;
  /** Those files as [name, bytes, modified in minutes since 1970], largest first. A bundle keeps only its top level's. */
  entries: [string, number, number][];
  /** The oldest and newest modified time of a file inside, in ms. */
  oldest?: number; newest?: number;
  /**
   * Its loose files by extension ('' is none), as [type, files, bytes], and by
   * the month they were modified, as [month, files]. A bundle counts
   * everything inside. `profile` adds them up for a whole folder.
   */
  ownTypes: [string, number, number][]; ownMonths: [number, number][];
  /** Largest first. Empty for a tile that can't be opened. */
  children: Folder[];
}
export interface Walk { root: Folder; walkedAt: string; ms: number; cached: boolean }
export interface WalkProgress { folders: number; files: number; bytes: number }

/** macOS folders that act as one file: apps, libraries, and documents. */
const BUNDLE = /\.(app|bundle|framework|plugin|kext|appex|photoslibrary|photolibrary|aplibrary|migratedphotolibrary|fcpbundle|imovielibrary|musiclibrary|tvlibrary|lrlibrary|lrdata|xcarchive|pkg|mpkg|rtfd|pages|numbers|key|band|logicx|sparsebundle|dtbase2)$/i;
export const extension = (name: string) => {
  const dot = name.lastIndexOf('.');
  return dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toLowerCase() : '';
};
const earliest = (a: number | undefined, b: number | undefined) => a === undefined ? b : b === undefined ? a : Math.min(a, b);
const latest = (a: number | undefined, b: number | undefined) => a === undefined ? b : b === undefined ? a : Math.max(a, b);

/** At most n filesystem calls at once. Only the calls are limited, never the recursion, so it can't deadlock. */
function limiter(n: number) {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (active >= n) await new Promise<void>(resolve => waiting.push(resolve));
    active++;
    try { return await task(); } finally { active--; waiting.shift()?.(); }
  };
}

/** The folder at a path in a walked tree, if the walk saw it. */
export function findFolder(root: Folder, path: string): Folder | undefined {
  let at: Folder | undefined = root;
  while (at && at.path !== path) at = at.children.find(child => path === child.path || path.startsWith(child.path + sep));
  return at;
}

/** Give each folder its parent, which the saved walk leaves out. */
export function link(folder: Folder, parent?: Folder): Folder {
  folder.parent = parent;
  for (const child of folder.children) link(child, folder);
  return folder;
}

/**
 * Read a folder's tree without changing anything: lstat only, symlinks not
 * followed, stopping at other drives. A bundle is walked for its
 * size, then kept as one tile. A hard-linked file counts once.
 */
export async function walkTree(root: string, options: { signal?: AbortSignal; onProgress?: (progress: WalkProgress) => void } = {}): Promise<Walk> {
  const started = Date.now(), device = (await lstat(root)).dev, seen = new Set<number>(), limit = limiter(64);
  const progress: WalkProgress = { folders: 0, files: 0, bytes: 0 };
  let reported = 0;

  async function visit(path: string, name: string, kind: Kind): Promise<Folder> {
    options.signal?.throwIfAborted();
    const folder: Folder = { name, path, kind, bytes: 0, files: 0, folders: 0, ownBytes: 0, ownFiles: 0, entries: [], ownTypes: [], ownMonths: [], children: [] };
    const types = new Map<string, [number, number]>(), months = new Map<number, number>(), loose: [string, number, number][] = [];
    if (kind === 'mount' || kind === 'unreadable') return folder;
    let entries;
    try { entries = await limit(() => readdir(path, { withFileTypes: true })); }
    catch { folder.kind = 'unreadable'; return folder; }
    progress.folders++;

    await Promise.all(entries.filter(entry => !entry.isDirectory()).map(async entry => {
      let st;
      try { st = await limit(() => lstat(join(path, entry.name))); } catch { return; }
      if (st.isFile() && st.nlink > 1) {
        if (seen.has(st.ino)) return;
        seen.add(st.ino);
      }
      folder.ownFiles++; folder.ownBytes += st.size; loose.push([entry.name, st.size, Math.floor(st.mtimeMs / 60000)]);
      const type = extension(entry.name), sum = types.get(type) ?? [0, 0];
      types.set(type, [sum[0] + 1, sum[1] + st.size]);
      if (st.isFile()) {
        folder.oldest = earliest(folder.oldest, st.mtimeMs); folder.newest = latest(folder.newest, st.mtimeMs);
        const month = monthOf(st.mtimeMs);
        months.set(month, (months.get(month) ?? 0) + 1);
      }
      progress.files++; progress.bytes += st.size;
    }));
    const subfolders = await Promise.all(entries.filter(entry => entry.isDirectory()).map(async entry => {
      const child = join(path, entry.name);
      try {
        const st = await limit(() => lstat(child));
        return { path: child, name: entry.name, kind: (st.dev !== device ? 'mount' : BUNDLE.test(entry.name) ? 'bundle' : 'folder') as Kind };
      } catch { return { path: child, name: entry.name, kind: 'unreadable' as Kind }; }
    }));
    if (Date.now() - reported >= 100) { reported = Date.now(); options.onProgress?.({ ...progress }); }

    const children = await Promise.all(subfolders.map(sub => visit(sub.path, sub.name, sub.kind)));
    folder.bytes = folder.ownBytes; folder.files = folder.ownFiles;
    for (const child of children) {
      folder.bytes += child.bytes; folder.files += child.files; folder.folders += 1 + child.folders;
      folder.oldest = earliest(folder.oldest, child.oldest); folder.newest = latest(folder.newest, child.newest);
    }
    folder.ownTypes = [...types].map(([type, [files, bytes]]) => [type, files, bytes]);
    folder.ownMonths = [...months];
    folder.entries = loose.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    folder.children = children.sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name));
    if (folder.kind !== 'folder') {
      // A bundle is one tile: it keeps what's inside as its own, then lets its folders go.
      const inside = profile(folder);
      folder.ownTypes = [...inside.types].map(([type, { files, bytes }]) => [type, files, bytes]);
      folder.ownMonths = [...inside.months];
      folder.ownBytes = folder.bytes; folder.ownFiles = folder.files; folder.children = [];
    }
    return folder;
  }

  const folder = await visit(root, root, 'folder');
  options.onProgress?.({ ...progress });
  return { root: link(folder), walkedAt: new Date().toISOString(), ms: Date.now() - started, cached: false };
}

// The saved walk: one gzipped JSON file per folder walked, in the catalog.
// Version 4 keeps every loose file by name, for search and file rows; an older one is walked again.
const VERSION = 4;
type Packed = [name: string, kind: Kind, bytes: number, files: number, folders: number, ownBytes: number, ownFiles: number, oldest: number | null, newest: number | null, ownTypes: [string, number, number][], ownMonths: [number, number][], entries: [string, number, number][], children: Packed[]];
const pack = (f: Folder): Packed => [f.name, f.kind, f.bytes, f.files, f.folders, f.ownBytes, f.ownFiles, f.oldest ?? null, f.newest ?? null, f.ownTypes, f.ownMonths, f.entries, f.children.map(pack)];
function unpack(p: Packed, path: string): Folder {
  const [name, kind, bytes, files, folders, ownBytes, ownFiles, oldest, newest, ownTypes, ownMonths, entries, children] = p;
  return { name, path, kind, bytes, files, folders, ownBytes, ownFiles, entries, ownTypes, ownMonths, ...(oldest !== null && { oldest }), ...(newest !== null && { newest }), children: children.map(c => unpack(c, join(path, c[0]))) };
}
const walkFile = (home: string, root: string) => join(home, 'regions', 'walks', `${createHash('sha256').update(root).digest('hex').slice(0, 32)}.json.gz`);

export async function saveWalk(home: string, walk: Walk): Promise<void> {
  const file = walkFile(home, walk.root.path), temp = `${file}.${randomUUID()}.tmp`;
  await mkdir(dirname(file), { recursive: true });
  try {
    const handle = await open(temp, 'wx', 0o600);
    try { await handle.writeFile(gzipSync(JSON.stringify({ schemaVersion: VERSION, root: walk.root.path, walkedAt: walk.walkedAt, ms: walk.ms, tree: pack(walk.root) }))); await handle.sync(); }
    finally { await handle.close(); }
    await rename(temp, file);
  } finally { await rm(temp, { force: true }); }
}

/** The saved walk of this folder, or none when there isn't one or it can't be read. */
export async function loadWalk(home: string, root: string): Promise<Walk | undefined> {
  try {
    const saved = JSON.parse(gunzipSync(await readFile(walkFile(home, root))).toString('utf8'));
    if (saved?.schemaVersion !== VERSION || saved.root !== root) return undefined;
    return { root: link(unpack(saved.tree, root)), walkedAt: saved.walkedAt, ms: saved.ms, cached: true };
  } catch { return undefined; }
}

/** Every saved walk, for finding a folder's size wherever it was walked from. Ones that can't be read are skipped. */
export async function savedWalks(home: string): Promise<Walk[]> {
  const folder = join(home, 'regions', 'walks');
  let names: string[] = [];
  try { names = (await readdir(folder)).filter(name => name.endsWith('.json.gz')); } catch { return []; }
  const walks: Walk[] = [];
  for (const name of names) {
    try {
      const saved = JSON.parse(gunzipSync(await readFile(join(folder, name))).toString('utf8'));
      if (saved?.schemaVersion === VERSION && typeof saved.root === 'string') walks.push({ root: link(unpack(saved.tree, saved.root)), walkedAt: saved.walkedAt, ms: saved.ms, cached: true });
    } catch { /* skipped */ }
  }
  return walks;
}
