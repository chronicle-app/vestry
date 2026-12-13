import { lstat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { canonical, within } from '../fs-util.js';
import { usage } from '../errors.js';
import { homePath, type Context } from '../home.js';
import { bytes, count, plural } from '../output/index.js';
import { Catalog } from '../catalog/db.js';
import { STATES, Choices, tally, type Taken } from './choices.js';
import { preservedOf } from '../accessions.js';
import { itemSize, partsOf } from './layout.js';
import { findFolder, loadWalk, saveWalk, walkTree, type Walk, type WalkProgress } from './walk.js';

/** A folder being surveyed: its walk, the choices made, and a way to walk it again. */
export interface Session {
  home: string; walk: Walk; choices: Choices; rewalk(onProgress?: (progress: WalkProgress) => void): Promise<Walk>;
  /**
   * A map of something that isn't folders on a drive, like what's in Porter:
   * nothing is read from its paths, and nothing can be marked. `told` is the
   * numbers for the top line, each with what it is.
   */
  fixed?: { told: [value: string, label: string][] };
}

/**
 * Open a folder for survey: the saved walk, or a fresh one, and the catalog's
 * choices. Nothing in the folder changes.
 */
export async function openSurvey(input: string, context: Context & { refresh?: boolean } = {}): Promise<Session> {
  const path = resolve(input);
  if (!(await lstat(path).catch(() => undefined))?.isDirectory()) throw usage(`Not a folder: ${input}`, 'Pass a folder. Symlinks aren\'t followed.');
  const root = await canonical(path);
  const home = homePath(context.home);
  const fresh = async (onProgress?: (progress: WalkProgress) => void) => {
    const walk = await walkTree(root, { signal: context.signal, onProgress });
    if (walk.root.kind === 'unreadable') throw usage(`Can't read ${root}`, 'Check that you can open it. On a Mac, your terminal may need Full Disk Access in System Settings.');
    await saveWalk(home, walk);
    return walk;
  };
  const saved = context.refresh ? undefined : await loadWalk(home, root);
  const walk = saved ?? await fresh(p => context.onActivity?.(`Reading ${count(p.files)} ${plural('files', p.files)}, ${bytes(p.bytes)}`));
  const choices = await Choices.load(home);
  choices.knowAccessions(accessionsUnder(home, root));
  const session: Session = { home, walk, choices, rewalk: async onProgress => (session.walk = await fresh(onProgress)) };
  return session;
}

/** The folders below `root` that are copies of accessions, by where each was last seen, with what the catalog has on each. */
function accessionsUnder(home: string, root: string): Map<string, Taken> {
  const catalog = Catalog.open(home);
  try {
    const copies = catalog.copies(), accessions = new Map(catalog.accessions().map(a => [a.number, a]));
    return new Map(copies.filter(copy => copy.kind === 'folder' && within(copy.location, root)).map(copy => {
      const accession = accessions.get(copy.number)!, all = copies.filter(other => other.number === copy.number);
      return [copy.location, { number: copy.number, copies: all.length, preserved: preservedOf(accession, all), behind: copy.tip !== accession.tip }];
    }));
  } finally { catalog.close(); }
}

/** What a survey found and what's been decided, for --json and the summary. */
export function surveyResult(session: Session): Record<string, unknown> {
  const { walk, choices } = session, root = walk.root, t = tally(choices, root);
  const percent = t.total ? Math.floor((t.total - t.unmarked) / t.total * 100) : 100;
  const shares = Object.fromEntries(STATES.map(state => [state, t[state]]));
  return {
    status: 'surveyed', root: root.path, walkedAt: walk.walkedAt, walkMs: walk.ms, fromSavedWalk: walk.cached,
    size: { bytes: root.bytes, files: root.files, folders: root.folders },
    bytes: { ...shares, unsurveyed: t.unmarked }, percentSurveyed: percent,
    folders: partsOf(root).map(item => {
      const files = item.type === 'files', mark = choices.get(item.folder.path, files), effective = choices.effective(item.folder, files);
      return { path: item.folder.path, ...(files && { files: true }), kind: files ? 'files' : item.folder.kind, bytes: itemSize(item), fileCount: files ? item.folder.ownFiles : item.folder.files,
        choice: effective.choice ?? null, source: effective.source ?? null, from: effective.from ?? null, accession: effective.number ?? null, note: mark?.note ?? null };
    }),
    marks: choices.under(root.path).map(mark => {
      // A mark is on a folder, its files together, or a single file.
      const folder = findFolder(root, mark.path), parent = folder?.path === mark.path ? undefined : findFolder(root, dirname(mark.path));
      const file = parent?.path === dirname(mark.path) ? parent.entries.find(([name]) => join(parent.path, name) === mark.path) : undefined;
      return { path: mark.path, ...(mark.files && { files: true }), choice: mark.choice ?? null, note: mark.note ?? null, at: mark.at,
        bytes: folder?.path === mark.path ? (mark.files ? folder.ownBytes : folder.bytes) : file ? file[1] : null };
    }),
  };
}
