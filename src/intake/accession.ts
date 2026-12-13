import { lstat } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { Catalog, type Accession, type Bag, type LeftOut, type ListedFile, type ListedFolder, type Sharing } from '../catalog/db.js';
import { driveOf, onDrive, type Drive } from '../catalog/drives.js';
import { availability, preservedOf } from '../accessions.js';
import { VestryError, usage } from '../errors.js';
import { canonical, exists } from '../fs-util.js';
import { homePath, type Context } from '../home.js';
import { count, pathArg, plural, tilde } from '../output/index.js';
import { Choices } from '../survey/choices.js';
import { fingerprint, listFolder, type FingerprintProgress, type Fingerprinted, type Listing, type Unread } from './fingerprint.js';
import { bagsIn } from './bags.js';
import { intakeQueue } from './queue.js';
import { folderHashes, tipOf } from './tip.js';

const SAYS: Record<Unread['reason'], string> = { unreadable: 'can\'t be opened', changed: 'changed while it was read', 'not downloaded': 'is in iCloud and not downloaded' };

/** A folder to fingerprint: its path, as given or as a task, made canonical. */
async function folderAt(input: string): Promise<string> {
  const path = resolve(input);
  const st = await lstat(path).catch(() => undefined);
  if (!st?.isDirectory()) throw usage(`Not a folder: ${tilde(input)}`, st ? 'Pass a folder. Symlinks aren\'t followed.' : 'Check the path. If it\'s on a drive, plug the drive in.');
  return canonical(path);
}

/** What a folder's examination tells as it goes: its listing once it's listed, and how far fingerprinting it has got. */
type Watching = { onListing?: (listing: Listing) => void; onFingerprint?: (progress: FingerprintProgress) => void };
/** What's left out, as the catalog keeps it: the path and the reason. */
const plainly = (out: LeftOut[]): LeftOut[] => out.map(({ path, reason }) => ({ path, reason }));

/** List a folder and fingerprint what's in it, reporting progress as it reads. */
async function read(path: string, drive: Drive, choices: Choices, catalog: Catalog, context: Context & Watching): Promise<{ listing: Listing; read: Fingerprinted }> {
  context.onActivity?.(`Listing ${tilde(path)}`);
  const listing = await listFolder(path, choices, context.signal);
  context.onListing?.(listing);
  const result = await fingerprint(listing, drive, catalog, {
    signal: context.signal,
    onProgress: p => {
      context.onFingerprint?.(p);
      context.onActivity?.(`Fingerprinting ${tilde(path)}: ${count(p.files)} of ${count(p.totalFiles)} ${plural('files', p.totalFiles)}`, String(p.bytes), String(p.totalBytes));
    },
  });
  return { listing, read: result };
}

/**
 * Fingerprint what intake will take in: the tasks below a folder, or the
 * folder itself when nothing below it is marked, or every task on a drive
 * that's plugged in. Nothing is accessioned, and nothing on disk changes.
 */
export async function fingerprintFolders(input: string | undefined, context: Context = {}): Promise<Record<string, unknown>> {
  const home = homePath(context.home);
  const within = input === undefined ? undefined : await folderAt(input);
  const queue = await intakeQueue({ ...context, within });
  const targets = queue.tasks.filter(task => task.available).map(task => task.path);
  if (within && !targets.length && !queue.tasks.length) targets.push(within);
  const choices = await Choices.load(home), catalog = Catalog.open(home);
  try {
    const folders: { path: string; drive: string; files: number; bytes: number; read: { files: number; bytes: number }; known: number; unread: Unread[]; leftOut: LeftOut[]; weeded: Listing['weeded'] }[] = [];
    for (const path of targets) {
      const drive = await driveOf(path);
      catalog.rememberDrive(drive);
      const { listing, read: result } = await read(path, drive, choices, catalog, context);
      folders.push({
        path, drive: drive.name, files: result.files.length, bytes: result.files.reduce((n, f) => n + f.size, 0),
        read: result.read, known: result.known, unread: result.unread, leftOut: plainly(listing.leftOut), weeded: listing.weeded,
      });
    }
    const sum = (key: 'files' | 'bytes') => folders.reduce((n, f) => n + f[key], 0);
    return {
      status: 'fingerprinted', folders, files: sum('files'), bytes: sum('bytes'),
      read: { files: folders.reduce((n, f) => n + f.read.files, 0), bytes: folders.reduce((n, f) => n + f.read.bytes, 0) },
      unplugged: queue.tasks.filter(task => !task.available).map(task => task.path),
    };
  } finally { catalog.close(); }
}

/** What fingerprinting a folder found, and how it compares with the accessions in the catalog, before anything is recorded. */
export interface Examined {
  path: string; drive: Drive; listing: Listing; read: Fingerprinted;
  files: ListedFile[]; folders: ListedFolder[]; tip: string; bytes: number;
  /** When its files were modified, the oldest and the newest, in ms. */
  oldest?: number; newest?: number;
  /** The accession it's a copy of already, by where it is. */
  existing?: Accession;
  /** Its files are what that accession held before it changed, so taking it in leaves the accession as it is. */
  behind?: boolean;
  /**
   * The accession that holds the same files already: whole, when `within` is
   * empty, which makes this folder another copy of it, or as a folder inside
   * it. `behind` when the files are what the accession held before it changed.
   */
  held?: { number: string; name: string; within: string; location: string; behind?: boolean };
  /** Other accessions that hold some of the same files. */
  overlap: Sharing[];
  /** Accessions it holds whole, as a folder inside it. */
  contains: { number: string; within: string }[];
  /** The other accessions that hold each file, by its path, for the files any hold. */
  holders: Map<string, string[]>;
  /** The BagIt bags in it, and what their manifests make of the fingerprints. */
  bags: Bag[];
}

/**
 * Fingerprint a folder and compare it with the catalog: whether it's an
 * accession already, held by one, holds one, or shares files with others.
 * Fingerprints are kept as they're read; nothing else is recorded.
 */
export async function examine(path: string, drive: Drive, choices: Choices, catalog: Catalog, context: Context & Watching = {}): Promise<Examined> {
  catalog.rememberDrive(drive);
  const { listing, read: result } = await read(path, drive, choices, catalog, context);
  const files = result.files, folders = folderHashes(files, listing.folders), tip = tipOf(folders), span = describe(files);
  const found = { path, drive, listing, read: result, files, folders, tip, bytes: span.bytes, oldest: span.oldest, newest: span.newest, bags: await bagsIn(path, files) };
  return { ...found, ...compare(found, catalog) };
}

/**
 * How fingerprinted files compare with the catalog as it is now: the
 * accession they are, the one that holds them, the ones they hold, and the
 * ones that share some of them. Cheap, so it's asked again whenever the
 * catalog changes.
 */
export function compare(examined: Pick<Examined, 'path' | 'drive' | 'files' | 'folders' | 'tip'>, catalog: Catalog): Pick<Examined, 'existing' | 'behind' | 'held' | 'overlap' | 'contains' | 'holders'> {
  const { path, drive, files, folders, tip } = examined;
  const existing = catalog.accessionAt(drive.id, onDrive(drive, path));
  // Its files as an accession has them now, whole or inside it, or failing that, as one had them before.
  const before = existing || !files.length ? undefined : catalog.hadTip(tip);
  const holder = existing || !files.length ? undefined : catalog.holding(tip)[0] ?? (before ? { number: before, name: '', within: '', behind: true } : undefined);
  const by = holder && catalog.accession(holder.number);
  const byTip = new Map<string, Accession[]>();
  for (const a of catalog.accessions()) byTip.set(a.tip, [...byTip.get(a.tip) ?? [], a]);
  const shared = catalog.shared(files, existing?.number);
  return {
    existing, behind: !!existing && existing.tip !== tip && catalog.history(existing.number).some(was => was.tip === tip),
    held: holder && by ? { number: holder.number, name: by.name, within: holder.within, location: by.location, ...('behind' in holder && { behind: true }) } : undefined,
    overlap: shared.by, holders: shared.files,
    contains: folders.filter(f => f.path).flatMap(f => (byTip.get(f.hash) ?? []).filter(a => a.number !== existing?.number).map(a => ({ number: a.number, within: f.path }))),
  };
}

/**
 * How examined files compare once another folder is recorded as a new
 * accession. Only what they share with it can have changed, so it's worked
 * out from the two in memory, without asking the catalog: quick enough to do
 * for every folder waiting, each time one is taken in.
 */
export function compareWith(examined: Examined, recorded: Examined, accession: { number: string; name: string }): Pick<Examined, 'held' | 'overlap' | 'contains' | 'holders'> {
  const { number, name } = accession, fingerprints = new Set(recorded.files.map(f => f.sha256)), holders = new Map(examined.holders);
  let files = 0, bytes = 0;
  for (const f of examined.files) {
    if (!fingerprints.has(f.sha256)) continue;
    files++; bytes += f.size;
    holders.set(f.path, [...(holders.get(f.path) ?? []).filter(n => n !== number), number].sort());
  }
  const overlap = [...examined.overlap.filter(o => o.number !== number), ...(files ? [{ number, name, files, bytes }] : [])]
    .sort((a, b) => b.files - a.files || a.number.localeCompare(b.number));
  const within = examined.existing || examined.held || !examined.files.length ? undefined : recorded.folders.find(f => f.hash === examined.tip);
  return {
    held: examined.held ?? (within && { number, name, within: within.path, location: recorded.path }),
    overlap, holders,
    contains: [...examined.contains.filter(c => c.number !== number), ...examined.folders.filter(f => f.path && f.hash === recorded.tip).map(f => ({ number, within: f.path }))],
  };
}

/** The files a folder's fingerprinting couldn't read, as the error that stops an accession. */
export function unreadError(examined: Examined): VestryError {
  const unread = examined.read.unread, [first] = unread, rest = unread.length - 1;
  return new VestryError('FILES_UNREAD', `${count(unread.length)} ${plural('files', unread.length)} couldn't be read`, 4, { unread },
    `${first.path} ${SAYS[first.reason]}${rest ? `, and ${count(rest)} more ${rest === 1 ? 'file' : 'files'} too` : ''}. Fix ${rest ? 'them' : 'it'} and run this again, or leave ${rest ? 'them' : 'it'} out: \`vestry accession ${pathArg(examined.path)} --leave-out\``);
}

/**
 * Record what examining a folder found: a new accession under the next
 * number, a new tip for one whose files changed, or the folder as held by the
 * accession that has its files already. Files that couldn't be read stop it,
 * unless `leaveOut` lists them as left out.
 */
export function record(examined: Examined, catalog: Catalog, choices: Choices, options: { title?: string; description?: string; leaveOut?: boolean } = {}): Record<string, unknown> {
  const { path, drive, listing, read: result, files, folders, tip } = examined;
  if (result.unread.length && !options.leaveOut) throw unreadError(examined);
  const leftOut: LeftOut[] = plainly([...listing.leftOut, ...result.unread]);
  const facts = {
    path, drive: drive.name, driveId: drive.id, tip, files: files.length, bytes: examined.bytes,
    ...(examined.oldest !== undefined && { oldest: new Date(examined.oldest).toISOString(), newest: new Date(examined.newest!).toISOString() }),
    leftOut, weeded: listing.weeded, read: result.read, known: result.known, bags: examined.bags,
  };
  const now = new Date().toISOString(), where = onDrive(drive, path), span = describe(files);

  const here = { kind: 'folder' as const, drive: drive.id, driveName: drive.name, path: where, location: path, tip };
  // A copy of an accession already: the same number, and a new tip if its files changed.
  const existing = examined.existing;
  if (existing) {
    if (existing.tip === tip) {
      catalog.saveCopy({ number: existing.number, ...here }, now);
      return { status: 'unchanged', number: existing.number, name: existing.name, ...facts };
    }
    // What the accession held before another copy of it changed: this one is behind, and the accession stays as it is.
    if (catalog.history(existing.number).some(was => was.tip === tip)) {
      catalog.saveCopy({ number: existing.number, ...here }, now);
      return { status: 'behind', number: existing.number, name: existing.name, currentTip: existing.tip, ...facts };
    }
    catalog.saveAccession({ ...existing, ...span, ...here, updatedAt: now }, files, folders, leftOut);
    catalog.saveBags(tip, examined.bags);
    return { status: 'updated', number: existing.number, name: existing.name, previousTip: existing.tip, ...facts, overlap: examined.overlap };
  }

  // The whole of an accession, in another place: one more copy of it.
  if (examined.held && !examined.held.within) {
    const held = examined.held;
    catalog.saveCopy({ number: held.number, ...here }, now);
    return { status: 'copy', number: held.number, name: basename(path), copyOf: held.name, behind: !!held.behind, copies: catalog.copies(held.number).filter(copy => copy.kind === 'folder').length, ...facts };
  }

  // Held already, as a folder inside an accession.
  if (examined.held) {
    const held = examined.held;
    catalog.recordHeld({ drive: drive.id, path: where, location: path, hash: tip, number: held.number, within: held.within, at: now });
    return { status: 'held', number: held.number, name: basename(path), heldBy: held.name, within: held.within, heldAt: held.location, ...facts };
  }

  const description = options.description ?? choices.get(path)?.note;
  const accession: Accession = {
    number: catalog.nextNumber(new Date().getFullYear()), tip, drive: drive.id, driveName: drive.name, path: where, location: path,
    name: basename(path), ...(options.title && { title: options.title }), ...(description && { description }), ...span, accessionedAt: now, updatedAt: now,
  };
  catalog.saveAccession(accession, files, folders, leftOut);
  catalog.saveBags(tip, examined.bags);
  return { status: 'accessioned', number: accession.number, name: accession.name, ...(accession.title && { title: accession.title }), ...(accession.description && { description: accession.description }),
    ...facts, overlap: examined.overlap, contains: examined.contains };
}

/**
 * Take a folder into the catalog as an accession: fingerprint its files, then
 * record each by its path and fingerprint, under a new accession number. A
 * folder that's a copy of an accession already keeps its number, and gives it
 * a new tip if its files changed. One whose files are the whole of an
 * accession becomes another copy of it, and one that's a folder inside an
 * accession is recorded as held; neither is accessioned again.
 * Files that can't be read stop it, unless `leaveOut` lists them as left out.
 * Nothing on disk changes.
 */
export async function accessionFolder(input: string, context: Context & { title?: string; description?: string; leaveOut?: boolean } = {}): Promise<Record<string, unknown>> {
  const path = await folderAt(input), home = homePath(context.home);
  const drive = await driveOf(path), choices = await Choices.load(home), catalog = Catalog.open(home);
  try { return record(await examine(path, drive, choices, catalog, context), catalog, choices, context); }
  finally { catalog.close(); }
}

/**
 * Every accession, by number, and whether its folder is there now:
 * `available`, `missing` when its drive is plugged in but the folder isn't on
 * it, or `unplugged`, and whether it's preserved: `yes` once a remote has a checked copy, `local` while Porter's copy is the only one. Offline, nothing is checked. A catalog that doesn't
 * exist yet isn't made.
 */
/** How far an accession's files have got: on a remote, only in Porter, or nowhere but their folder. */
type Preserved = 'yes' | 'local' | 'no';
export async function listAccessions(context: Context & { offline?: boolean } = {}): Promise<(Accession & { availability: string; preserved: Preserved; copies: number })[]> {
  const home = homePath(context.home);
  if (!await exists(join(home, 'vestry-catalog.sqlite'))) return [];
  const catalog = Catalog.open(home);
  try {
    const copies = catalog.copies();
    return await Promise.all(catalog.accessions().map(async a => ({
      ...a, availability: context.offline ? 'not-checked-offline' : await availability(a, catalog),
      preserved: preservedOf(a, copies), copies: copies.filter(copy => copy.number === a.number).length,
    })));
  } finally { catalog.close(); }
}

/** An accession's size and dates, from its files. */
function describe(files: ListedFile[]): Pick<Accession, 'files' | 'bytes' | 'oldest' | 'newest'> {
  let oldest = Infinity, newest = -Infinity, bytes = 0;
  for (const f of files) { oldest = Math.min(oldest, f.modified); newest = Math.max(newest, f.modified); bytes += f.size; }
  return { files: files.length, bytes, ...(files.length && { oldest, newest }) };
}
