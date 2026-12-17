import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { Catalog, type Accession, type Copy } from './catalog/db.js';
import { copyAvailability, folderOf, readFolder, withAccession } from './accessions.js';
import { VestryError } from './errors.js';
import { homePath, type Context } from './home.js';
import { count } from './output/index.js';
import { cidOf, each, loadPorter, type File, type PorterStore } from './preserve.js';

type Options = Context & { full?: boolean };
type Problem = { path: string; reason: string };
/**
 * What was found of a copy against the tip it's recorded at. A folder is
 * `ok`, `changed`, `damaged`, `missing` from a drive that's plugged in, or
 * `unplugged`. A Porter copy is `ok`, `incomplete`, `damaged`, or `gone` when
 * the store's folder isn't there. A remote copy is `ok` or `unverified`,
 * when Porter doesn't count a checked copy there. `behind` is a copy that
 * holds what the accession was before its files changed.
 */
interface Checked {
  id: number; kind: Copy['kind']; drive: string; location: string; tip: string; behind: boolean;
  status: 'ok' | 'changed' | 'damaged' | 'missing' | 'unplugged' | 'incomplete' | 'gone' | 'unverified';
  problems: Problem[]; read?: { files: number; bytes: number };
}
interface Row {
  number: string; name: string; path: string; tip: string; files: number; bytes: number;
  status: 'checked' | 'unchecked' | 'incomplete' | 'missing' | 'changed' | 'damaged';
  copies: Checked[];
}

/** The Porter stores the catalog names, opened as they're asked for. One whose folder isn't there is never made. */
class Stores {
  private open = new Map<string, PorterStore | undefined>();
  async at(root: string): Promise<PorterStore | undefined> {
    if (!this.open.has(root)) {
      const there = !!(await lstat(root).catch(() => undefined))?.isDirectory();
      this.open.set(root, there ? await (await loadPorter()).Porter.open({ root }) : undefined);
    }
    return this.open.get(root);
  }
  close() { for (const store of this.open.values()) store?.close(); }
}

const byPath = (problems: Problem[]) => problems.sort((x, y) => x.path < y.path ? -1 : 1);
/** A tip's files by the CID of their bytes. Files with the same bytes share a blob, and what's wrong with it is wrong with each of them. */
function blobsOf(tip: string, catalog: Catalog): Map<string, File[]> {
  const byCid = new Map<string, File[]>();
  for (const file of catalog.tipFiles(tip)) byCid.set(cidOf(file.sha256), [...byCid.get(cidOf(file.sha256)) ?? [], file]);
  return byCid;
}

/** Whether each file a folder copy should hold is there at the size it was taken in with. Nothing is read. */
async function lookAtFolder(copy: Copy, catalog: Catalog): Promise<Pick<Checked, 'status' | 'problems'>> {
  const problems: Problem[] = [];
  await each(catalog.tipFiles(copy.tip), async file => {
    const stat = await lstat(join(copy.location, file.path)).catch(() => undefined);
    if (!stat?.isFile()) problems.push({ path: file.path, reason: 'missing' });
    else if (stat.size !== file.size) problems.push({ path: file.path, reason: 'changed' });
  }, 16);
  return { status: problems.length ? 'changed' : 'ok', problems: byPath(problems) };
}

/**
 * Compare a Porter copy with its tip: that every blob is there at its file's
 * size, or with `full`, read to the end, which checks each against its CID.
 */
async function lookInPorter(a: Accession, copy: Copy, catalog: Catalog, stores: Stores, context: Options): Promise<Pick<Checked, 'status' | 'problems'>> {
  const porter = await stores.at(copy.location);
  if (!porter) return { status: 'gone', problems: [] };
  const byCid = blobsOf(copy.tip, catalog), problems: Problem[] = [];
  const total = [...byCid.values()].reduce((n, f) => n + f[0].size, 0);
  const wrong = (files: File[], reason: string) => { for (const file of files) problems.push({ path: file.path, reason }); };
  let done = 0, read = 0;
  await each([...byCid], async ([cid, files]) => {
    context.signal?.throwIfAborted();
    if (!context.full) {
      const size = await porter.local.size(cid);
      if (size === undefined) wrong(files, 'missing');
      else if (size !== files[0].size) wrong(files, 'damaged');
      return;
    }
    try {
      const blob = await porter.local.get(cid);
      if (!blob) wrong(files, 'missing');
      else for await (const chunk of blob.stream) read += chunk.length;
    } catch (error) {
      if ((error as Error).name !== 'IntegrityError') throw error;
      wrong(files, 'damaged');
    }
    context.onActivity?.(`Checking ${a.number} in Porter: ${count(++done)} of ${count(byCid.size)} blobs`, String(read), String(total));
  }, context.full ? 4 : 16);
  if (!copy.manifest || await porter.local.size(copy.manifest) === undefined) problems.push({ path: '(manifest)', reason: 'missing' });
  return { status: problems.some(p => p.reason === 'damaged') ? 'damaged' : problems.length ? 'incomplete' : 'ok', problems: byPath(problems) };
}

/** Whether Porter still counts a checked copy of every blob on a remote. That's Porter's word: the remote isn't asked. */
async function lookAtRemote(copy: Copy, siblings: Copy[], catalog: Catalog, stores: Stores): Promise<Pick<Checked, 'status' | 'problems'>> {
  const porter = await stores.at(copy.drive), manifest = siblings.find(other => other.kind === 'porter' && other.location === copy.drive && other.tip === copy.tip)?.manifest;
  if (!porter || !manifest) return { status: 'unverified', problems: [] };
  const there = (cid: string) => porter.local.index.replicas(cid).some(replica => replica.tier === copy.path && replica.state === 'verified');
  return { status: [...blobsOf(copy.tip, catalog).keys(), manifest].every(there) ? 'ok' : 'unverified', problems: [] };
}

/** Compare one copy with the tip it's recorded at, and keep what was found with it. A copy that can't be reached is left as it was. */
async function checkCopy(a: Accession, copy: Copy, siblings: Copy[], catalog: Catalog, stores: Stores, context: Options): Promise<Checked> {
  const base = { id: copy.id, kind: copy.kind, drive: copy.driveName, location: copy.location, tip: copy.tip, behind: copy.tip !== a.tip };
  let found: Pick<Checked, 'status' | 'problems' | 'read'>;
  if (copy.kind === 'porter') found = await lookInPorter(a, copy, catalog, stores, context);
  else if (copy.kind === 'remote') found = await lookAtRemote(copy, siblings, catalog, stores);
  else {
    const state = await copyAvailability(copy, catalog.mounts());
    if (state !== 'available') return { ...base, status: state, problems: [] };
    try {
      await folderOf(a, catalog, copy);
      found = context.full ? await readFolder(a, copy, catalog, context) : await lookAtFolder(copy, catalog);
    } catch (error) {
      // A folder that's there but on another drive than the copy was recorded on.
      if (!(error instanceof VestryError) || error.code !== 'STATE_CONFLICT') throw error;
      return { ...base, status: 'unplugged', problems: [] };
    }
  }
  catalog.verifyCopy(copy.id, context.full ? 'full' : 'quick', found.status);
  return { ...base, status: found.status, problems: found.problems, ...(found.read && { read: found.read }) };
}

/** How an accession stands, worst first, from how its copies do. One with no copy that could be reached is `unchecked`. */
function standing(copies: Checked[]): Row['status'] {
  const any = (...statuses: Checked['status'][]) => copies.some(copy => statuses.includes(copy.status));
  return any('damaged') ? 'damaged' : any('changed') ? 'changed' : any('missing') ? 'missing' : any('incomplete', 'gone', 'unverified') ? 'incomplete'
    : copies.every(copy => copy.status === 'unplugged') ? 'unchecked' : 'checked';
}

const exitFor = (rows: Row[]) => rows.some(r => r.status === 'damaged') ? 3 : rows.some(r => r.status !== 'checked' && r.status !== 'unchecked') ? 1 : 0;

/**
 * Check accessions' copies against the catalog. One accession has every file
 * read again in each copy that can be reached: its folders, and Porter. Named
 * by a folder's path, only that copy is read. With none named, every copy of
 * every accession is looked over: that its files or blobs are there at the
 * right size, which reads nothing, or with `full`, every byte. What's found
 * of each copy is kept with it. Nothing on disk changes.
 */
export async function check(ref: string | undefined, context: Options = {}): Promise<Record<string, unknown>> {
  const stores = new Stores();
  const row = async (a: Accession, catalog: Catalog, options: Options, only?: Copy): Promise<Row> => {
    const all = catalog.copies(a.number), copies: Checked[] = [];
    for (const copy of only ? [only] : all) copies.push(await checkCopy(a, copy, all, catalog, stores, options));
    return { number: a.number, name: a.name, path: (only ?? a).location, tip: a.tip, files: a.files, bytes: a.bytes, status: standing(copies), copies };
  };
  try {
    if (ref !== undefined) return await withAccession(ref, context, async (a, catalog, named) => {
      const result = await row(a, catalog, { ...context, full: true }, named);
      // With no copy to read, say why of the folder that was asked for, or the first there is.
      const folder = named ?? catalog.copies(a.number).find(copy => copy.kind === 'folder');
      if (folder && result.copies.every(copy => ['unplugged', 'missing', 'gone'].includes(copy.status))) await folderOf(a, catalog, folder);
      const folders = result.copies.filter(copy => copy.kind === 'folder');
      return {
        ...result, depth: 'full', problems: folders.flatMap(copy => copy.problems), checkedAt: new Date().toISOString(), exitCode: exitFor([result]),
        read: { files: folders.reduce((n, copy) => n + (copy.read?.files ?? 0), 0), bytes: folders.reduce((n, copy) => n + (copy.read?.bytes ?? 0), 0) },
      };
    });
    const catalog = Catalog.open(homePath(context.home));
    try {
      const rows: Row[] = [];
      for (const a of catalog.accessions()) {
        context.signal?.throwIfAborted();
        if (!context.full) context.onActivity?.(`Checking ${a.number}`);
        rows.push(await row(a, catalog, context));
      }
      const exitCode = exitFor(rows);
      return { status: exitCode === 3 ? 'damaged' : exitCode ? 'changed' : 'checked', depth: context.full ? 'full' : 'quick', accessions: rows, exitCode };
    } finally { catalog.close(); }
  } finally { stores.close(); }
}
