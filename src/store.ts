import { createHash } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { preservedOf, withAccession } from './accessions.js';
import { Catalog, type Accession } from './catalog/db.js';
import { VestryError, usage } from './errors.js';
import { homePath, type Context } from './home.js';
import { bytes, count, plural, tilde } from './output/index.js';
import { cidOf, loadPorter, manifestOf } from './preserve.js';
import { Choices, type Taken } from './survey/choices.js';
import type { Session } from './survey/index.js';
import { monthOf } from './survey/profile.js';
import { extension, link, type Folder } from './survey/walk.js';

type Options = Context & { porter?: string };
type Tally = { blobs: number; bytes: number };
/** How a blob is held: by `one` accession, `shared` by several, by `earlier` files no accession has now, or `unknown` to the catalog. */
type Holding = 'one' | 'shared' | 'earlier' | 'unknown';
/** A blob in the store, and what the catalog says of it. */
interface Blob {
  size: number;
  /** The accessions whose files are these bytes now. */
  holders: Set<string>;
  /** The accession that had these bytes before its files changed, or '' for one that was forgotten. */
  past?: string;
  /** One name the bytes go by, an accession's own before an earlier one, and how many names there are. */
  number?: string; path?: string; names: number;
}
/** What one accession takes up in the store. */
interface Row {
  number: string; name: string;
  /** `whole` when every file's bytes are in the store, `partial` when some aren't. */
  state: 'whole' | 'partial';
  /** Its files whose bytes are there, and the blobs they come to, since files with the same bytes share one. */
  files: number; blobs: number; bytes: number;
  /** The bytes no other accession has, and the bytes it shares. */
  only: number; shared: number;
  /** Blobs from files it had before they changed, that nothing has now. */
  earlier: number;
  missing: { files: number; bytes: number };
}

const LARGEST = 10, LARGEST_OF_ONE = 25;
const holding = (blob: Blob): Holding => blob.holders.size > 1 ? 'shared' : blob.holders.size ? 'one' : blob.past !== undefined ? 'earlier' : 'unknown';
const add = (tally: Tally, size: number) => { tally.blobs++; tally.bytes += size; };

/** The store to measure: the one named, or the one the catalog's Porter copies are in, or Porter's own. Its folder is never made. */
async function rootOf(catalog: Catalog, context: Options): Promise<string> {
  const named = [...new Set(catalog.copies().filter(copy => copy.kind === 'porter').map(copy => copy.location))];
  if (!context.porter && named.length > 1) throw usage(`Accessions are in ${count(named.length)} Porter stores`, 'Pass `--porter DIR` to pick one.');
  const root = context.porter ? resolve(context.porter) : named[0] ?? (await loadPorter()).defaultRoot();
  if (!(await lstat(root).catch(() => undefined))?.isDirectory()) {
    throw new VestryError('RESOURCE_UNAVAILABLE', `Porter's folder isn't there: ${tilde(root)}`, 4, { porter: root }, 'Run `vestry preserve` to put your accessions in Porter.');
  }
  return root;
}

/**
 * Match every blob in a Porter store with the catalog's files. Porter knows
 * a blob's CID and size and nothing else, so what the bytes are called, and
 * which accession they belong to, comes from the catalog: a file's
 * fingerprint spells its blob's CID. Nothing is read from the store's blobs.
 */
async function measure(catalog: Catalog, context: Options, one?: Accession): Promise<Record<string, unknown>> {
  const root = await rootOf(catalog, context), porter = await (await loadPorter()).Porter.open({ root });
  try {
    const index = porter.local.index, blobs = new Map<string, Blob>();
    for (const cid of index.cids()) blobs.set(cid, { size: index.blob(cid)?.size ?? 0, holders: new Set(), names: 0 });

    const accessions = catalog.accessions(), owners = new Map<string, { number: string; current: boolean }>();
    for (const a of accessions) for (const { tip } of catalog.history(a.number)) owners.set(tip, { number: a.number, current: false });
    for (const a of accessions) owners.set(a.tip, { number: a.number, current: true });
    const rows = new Map<string, Row>(accessions.map(a => [a.number, { number: a.number, name: a.name, state: 'whole', files: 0, blobs: 0, bytes: 0, only: 0, shared: 0, earlier: 0, missing: { files: 0, bytes: 0 } }]));
    const mine: { path: string; size: number; cid: string }[] = [];

    for (const tip of catalog.tips()) {
      context.signal?.throwIfAborted();
      const owner = owners.get(tip), row = owner?.current ? rows.get(owner.number) : undefined, files = catalog.tipFiles(tip);
      const listed = cidOf(createHash('sha256').update(manifestOf(tip, files)).digest('hex'));
      for (const file of [...files.map(f => ({ ...f, cid: cidOf(f.sha256), list: false })), { path: '(file list)', size: 0, cid: listed, list: true }]) {
        const blob = blobs.get(file.cid);
        if (!blob) { if (row && !file.list) { row.missing.files++; row.missing.bytes += file.size; row.state = 'partial'; } continue; }
        if (row) {
          if (!file.list) row.files++;
          if (!blob.holders.size) Object.assign(blob, { number: row.number, path: file.path, names: 0 });
          blob.holders.add(row.number); blob.names++;
          if (one?.number === row.number && !file.list) mine.push({ path: file.path, size: blob.size, cid: file.cid });
        } else if (!blob.holders.size) {
          blob.past ??= owner?.number ?? '';
          if (!blob.path) Object.assign(blob, { number: owner?.number, path: file.path });
          blob.names++;
        }
      }
    }

    const held: Tally = { blobs: 0, bytes: 0 }, shared: Tally = { blobs: 0, bytes: 0 }, earlier: Tally = { blobs: 0, bytes: 0 }, unknown: Tally = { blobs: 0, bytes: 0 };
    for (const blob of blobs.values()) {
      const how = holding(blob);
      if (how === 'unknown') add(unknown, blob.size);
      else if (how === 'earlier') { add(earlier, blob.size); const row = rows.get(blob.past!); if (row) row.earlier += blob.size; }
      else {
        add(held, blob.size);
        if (how === 'shared') add(shared, blob.size);
        for (const number of blob.holders) { const row = rows.get(number)!; row.blobs++; row.bytes += blob.size; row[how === 'shared' ? 'shared' : 'only'] += blob.size; }
      }
    }
    const base = { status: 'measured', porter: root };
    if (one) {
      const others = (cid: string) => [...blobs.get(cid)!.holders].filter(number => number !== one.number).sort();
      const largest = mine.sort((x, y) => y.size - x.size || (x.path < y.path ? -1 : 1)).slice(0, LARGEST_OF_ONE).map(file => ({ ...file, also: others(file.cid) }));
      return { ...base, ...rows.get(one.number)!, tip: one.tip, of: { files: one.files, bytes: one.bytes }, largest };
    }
    const largest = [...blobs].sort(([, x], [, y]) => y.size - x.size).slice(0, LARGEST).map(([cid, blob]) => ({
      cid, size: blob.size, held: holding(blob), ...(blob.number && { number: blob.number }), ...(blob.path && { path: blob.path }), names: blob.names,
    }));
    const stored = [...rows.values()].filter(row => row.blobs || row.earlier);
    return { ...base, ...index.totals(), held, shared, earlier, unknown, remotes: index.counts(), accessions: stored, notWhole: [...rows.values()].filter(row => row.state === 'partial' || !row.blobs).length, largest };
  } finally { porter.close(); }
}

/**
 * Say what's taking up space in Porter: how much of the store is accessions'
 * files, how much of that more than one shares, what's left from files that
 * changed, and what the catalog doesn't know. For one accession, what it
 * takes up and its largest files there. Nothing in the store changes.
 */
export async function store(ref: string | undefined, context: Options = {}): Promise<Record<string, unknown>> {
  if (ref !== undefined) return withAccession(ref, context, (a, catalog) => measure(catalog, context, a));
  const catalog = Catalog.open(homePath(context.home));
  try { return await measure(catalog, context); } finally { catalog.close(); }
}

const emptyFolder = (name: string, path: string): Folder => ({ name, path, kind: 'folder', bytes: 0, files: 0, folders: 0, ownBytes: 0, ownFiles: 0, entries: [], ownTypes: [], ownMonths: [], children: [] });

/** A tree of folders built a file at a time, then added up the way a walk adds up a drive. */
class Grown {
  private inside = new WeakMap<Folder, Map<string, Folder>>();
  /** The folder called `name` in `parent`, made if it isn't there. `id` is its place in the path, when its name won't do. */
  folder(parent: Folder, name: string, id = name): Folder {
    const known = this.inside.get(parent) ?? new Map<string, Folder>();
    this.inside.set(parent, known);
    let child = known.get(id);
    if (!child) { child = emptyFolder(name, `${parent.path}/${id}`); known.set(id, child); parent.children.push(child); }
    return child;
  }
  /** Put a file where its path says, below `into`. */
  file(into: Folder, path: string, size: number, modified: number) {
    const parts = path.split('/'), name = parts.pop()!;
    let at = into;
    for (const part of parts) at = this.folder(at, part);
    at.entries.push([name, size, Math.floor(modified / 60000)]);
  }
  /** Add up sizes, types, and dates, largest first, and drop folders nothing went into. */
  settle(folder: Folder): Folder {
    const types = new Map<string, [number, number]>(), months = new Map<number, number>();
    for (const [name, size, minutes] of folder.entries) {
      const type = extension(name), sum = types.get(type) ?? [0, 0], ms = minutes * 60000, month = monthOf(ms);
      types.set(type, [sum[0] + 1, sum[1] + size]); months.set(month, (months.get(month) ?? 0) + 1);
      folder.ownFiles++; folder.ownBytes += size;
      folder.oldest = Math.min(folder.oldest ?? ms, ms); folder.newest = Math.max(folder.newest ?? ms, ms);
    }
    folder.bytes = folder.ownBytes; folder.files = folder.ownFiles;
    folder.children = folder.children.map(child => this.settle(child)).filter(child => child.files);
    for (const child of folder.children) {
      folder.bytes += child.bytes; folder.files += child.files; folder.folders += 1 + child.folders;
      if (child.oldest !== undefined) folder.oldest = Math.min(folder.oldest ?? child.oldest, child.oldest);
      if (child.newest !== undefined) folder.newest = Math.max(folder.newest ?? child.newest, child.newest);
    }
    folder.ownTypes = [...types].map(([type, [files, size]]) => [type, files, size]);
    folder.ownMonths = [...months];
    folder.entries.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    folder.children.sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name));
    return folder;
  }
}

/**
 * What Vestry has in Porter, as a tree for the survey's map: each accession
 * a folder, holding its files as it names them, at the size of their blobs.
 * A blob is counted once, under the first accession that has it, so the
 * whole comes to what Vestry takes up there. Blobs from files no accession
 * has now go under Earlier files. Blobs the catalog has no file for aren't
 * Vestry's, and only their size is told. Nothing can be marked.
 */
export async function storeMap(context: Options = {}): Promise<Session> {
  const home = homePath(context.home), catalog = Catalog.open(home);
  try {
    const root = await rootOf(catalog, context), porter = await (await loadPorter()).Porter.open({ root });
    try {
      const index = porter.local.index, left = new Map<string, number>(), grown = new Grown(), top = emptyFolder('Porter', 'Porter');
      for (const cid of index.cids()) left.set(cid, index.blob(cid)?.size ?? 0);
      /** Move each of a tip's blobs that's still unclaimed into a folder, with the list of its files. */
      const claim = (into: Folder, tip: string) => {
        const files = catalog.listedFiles(tip), list = cidOf(createHash('sha256').update(manifestOf(tip, files)).digest('hex'));
        const newest = files.reduce((n, file) => Math.max(n, file.modified), 0) || Date.now();
        for (const file of [...files.map(f => ({ ...f, cid: cidOf(f.sha256) })), { path: '(file list)', modified: newest, cid: list }]) {
          const size = left.get(file.cid);
          if (size === undefined) continue;
          left.delete(file.cid); grown.file(into, file.path, size, file.modified);
        }
      };
      const accessions = catalog.accessions().sort((x, y) => x.number < y.number ? -1 : 1), copies = catalog.copies();
      const taken = new Map<string, Taken>(), owners = new Map<string, Accession>(), current = new Set(accessions.map(a => a.tip));
      for (const a of accessions) {
        const folder = grown.folder(top, a.name, a.number), all = copies.filter(copy => copy.number === a.number);
        claim(folder, a.tip);
        taken.set(folder.path, { number: a.number, copies: all.length, preserved: preservedOf(a, all), behind: false });
        for (const { tip } of catalog.history(a.number)) owners.set(tip, a);
      }
      const earlier = grown.folder(top, 'Earlier files', 'earlier');
      for (const tip of catalog.tips()) {
        if (current.has(tip)) continue;
        const owner = owners.get(tip);
        claim(owner ? grown.folder(earlier, `${owner.number} ${owner.name}`, owner.number) : grown.folder(earlier, 'Forgotten accessions', 'forgotten'), tip);
      }
      grown.settle(top);
      const held = top.children.filter(child => taken.has(child.path)).length, other = [...left.values()].reduce((n, size) => n + size, 0);
      const choices = Choices.none();
      choices.knowAccessions(taken);
      const walk = { root: link(top), walkedAt: new Date().toISOString(), ms: 0, cached: false };
      return { home, walk, choices, rewalk: async () => walk, fixed: { told: [
        [bytes(top.bytes), 'in Porter'], [count(held), plural('accessions', held)], ...(other ? [[bytes(other), 'not Vestry\'s'] as [string, string]] : []),
      ] } };
    } finally { porter.close(); }
  } finally { catalog.close(); }
}
