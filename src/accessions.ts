import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Catalog, type Accession, type Check, type Copy, type Fingerprint } from './catalog/db.js';
import { driveOf, onDrive } from './catalog/drives.js';
import { VestryError, conflict, usage } from './errors.js';
import { canonical, exists } from './fs-util.js';
import { homePath, type Context } from './home.js';
import { count, pathArg, plural, tilde } from './output/index.js';

/** Files read at once while checking. */
const AT_ONCE = 4;
const isNumber = (ref: string) => /^\d{4}\.\d+$/.test(ref);

/**
 * Open the catalog to work on an accession a person named: its number, like
 * 2026.001, or the path of a folder that's a copy of it, which `work` is
 * given as `named`. The catalog isn't made if it isn't there yet; there's
 * nothing in it to find.
 */
export async function withAccession<T>(ref: string, context: Context, work: (accession: Accession, catalog: Catalog, named?: Copy) => Promise<T>): Promise<T> {
  const home = homePath(context.home);
  const missing = () => new VestryError('REFERENCE_UNAVAILABLE', isNumber(ref) ? `No accession ${ref}` : `${tilde(resolve(ref))} isn't an accession`, 4, {}, 'Run `vestry list` to see your accessions.');
  if (!await exists(join(home, 'vestry-catalog.sqlite'))) throw missing();
  const catalog = Catalog.open(home);
  try {
    let accession: Accession | undefined, named: Copy | undefined;
    if (isNumber(ref)) {
      const [year, serial] = ref.split('.');
      accession = catalog.accession(ref) ?? catalog.accession(`${year}.${serial.padStart(3, '0')}`);
    } else {
      const path = await canonical(ref);
      named = catalog.copies().find(copy => copy.kind === 'folder' && copy.location === path);
      accession = named && catalog.accession(named.number);
      if (!accession && (await lstat(path).catch(() => undefined))?.isDirectory()) {
        throw new VestryError('REFERENCE_UNAVAILABLE', `${tilde(path)} isn't an accession`, 4, {}, `To take it in: \`vestry accession ${pathArg(path)}\``);
      }
    }
    if (!accession) throw missing();
    return await work(accession, catalog, named);
  } finally { catalog.close(); }
}

export type Availability = 'available' | 'missing' | 'unplugged';
const isFolder = async (path: string | undefined) => !!path && !!(await lstat(path).catch(() => undefined))?.isDirectory();

/** Whether a folder copy is there: `available`, `missing` from a drive that's plugged in, or `unplugged`. */
export async function copyAvailability(copy: Copy, mounts: Map<string, string>): Promise<Availability> {
  return await isFolder(copy.location) ? 'available' : await isFolder(mounts.get(copy.drive)) ? 'missing' : 'unplugged';
}

/** Whether any folder copy of an accession is there, or failing that, whether one is missing from a drive that's plugged in. */
export async function availability(accession: Accession, catalog: Catalog): Promise<Availability> {
  const mounts = catalog.mounts(), states = await Promise.all(catalog.copies(accession.number).filter(copy => copy.kind === 'folder').map(copy => copyAvailability(copy, mounts)));
  return states.includes('available') ? 'available' : states.includes('missing') ? 'missing' : 'unplugged';
}

/** How far an accession's files have got: `yes` once a remote has them as they are now, `local` while Porter does, or `no`. */
export function preservedOf(accession: Accession, copies: Copy[]): 'yes' | 'local' | 'no' {
  const has = (kind: Copy['kind']) => copies.some(copy => copy.number === accession.number && copy.kind === kind && copy.tip === accession.tip);
  return has('remote') ? 'yes' : has('porter') ? 'local' : 'no';
}

/** A folder copy, once it's known to be there and on the drive it was recorded on. */
export async function folderOf(accession: Accession, catalog: Catalog, copy: Copy): Promise<string> {
  const state = await copyAvailability(copy, catalog.mounts());
  if (state === 'unplugged') throw new VestryError('REFERENCE_UNAVAILABLE', `${accession.number} is on ${copy.driveName}, which isn't plugged in`, 4, {}, `Plug in ${copy.driveName}, then run this again.`);
  if (state === 'missing') throw new VestryError('REFERENCE_UNAVAILABLE', `${accession.number}'s folder isn't there: ${tilde(copy.location)}`, 4, {}, 'If it moved, move it back, then run this again.');
  const drive = await driveOf(copy.location);
  if (drive.id !== copy.drive) throw conflict(`${tilde(copy.location)} is on ${drive.name} now, not ${copy.driveName}`, `Plug in ${copy.driveName}, then run this again.`);
  return copy.location;
}

/**
 * A folder to read an accession's files from: the copy that was named, or
 * the first copy that's there and holds the files as they are now. When none
 * is there, the error says why of the first that could be.
 */
export async function sourceOf(accession: Accession, catalog: Catalog, named?: Copy): Promise<Copy> {
  const current = named ? [named] : catalog.copies(accession.number).filter(copy => copy.kind === 'folder' && copy.tip === accession.tip), mounts = catalog.mounts();
  if (!current.length) throw new VestryError('REFERENCE_UNAVAILABLE', `No folder holds ${accession.number} as it is now`, 4, {}, `Run \`vestry show ${accession.number}\` to see its copies.`);
  let copy = current[0];
  for (const candidate of current) if (await copyAvailability(candidate, mounts) === 'available') { copy = candidate; break; }
  await folderOf(accession, catalog, copy);
  return copy;
}

/** Everything the catalog has on an accession: its copies and where each is, its tips, what's left out, its bags, and when it was last checked and counted. */
export async function showAccession(ref: string, context: Context = {}): Promise<Record<string, unknown>> {
  return withAccession(ref, context, async (accession, catalog) => {
    const copies = catalog.copies(accession.number), mounts = catalog.mounts();
    return {
    ...accession, availability: await availability(accession, catalog),
    copies: await Promise.all(copies.map(async copy => ({ ...copy, behind: copy.tip !== accession.tip, ...(copy.kind === 'folder' && { availability: await copyAvailability(copy, mounts) }) }))),
    tips: catalog.history(accession.number), leftOut: catalog.leftOut(accession.number, accession.tip), bags: catalog.bags(accession.tip),
    lastCheck: catalog.lastCheck(accession.number) ?? null, lastCount: catalog.lastCount(accession.number) ?? null,
    // Preserved once a remote has every file; local while Porter's copy is the only other one.
    preserved: preservedOf(accession, copies),
    };
  });
}

/** Change an accession's title or description. Nothing on disk changes. */
export async function editAccession(ref: string, fields: { title?: string; description?: string }, context: Context = {}): Promise<Record<string, unknown>> {
  if (fields.title === undefined && fields.description === undefined) throw usage('edit needs --title or --description', 'Empty text clears one: `--title ""`');
  return withAccession(ref, context, async (accession, catalog) => {
    catalog.describe(accession.number, fields);
    return { status: 'edited', ...catalog.accession(accession.number) };
  });
}

/**
 * Take an accession out of the catalog, or just one folder copy of it when
 * the copy's path is given and the accession has others. Its folders and
 * their survey marks stay as they are, so a folder still marked accession
 * waits in intake again.
 */
export async function forgetAccession(ref: string, context: Context = {}): Promise<Record<string, unknown>> {
  return withAccession(ref, context, async (accession, catalog, named) => {
    const folders = catalog.copies(accession.number).filter(copy => copy.kind === 'folder');
    if (named && folders.length > 1) {
      catalog.removeCopy(named.id);
      return { status: 'forgotten', copy: true, number: accession.number, name: accession.name, location: named.location, copies: folders.length - 1 };
    }
    catalog.forget(accession.number);
    return { status: 'forgotten', copy: false, number: accession.number, name: accession.name, location: named?.location ?? accession.location };
  });
}

type Problem = Check['problems'][number];

/**
 * Read every file in a folder copy of an accession again and compare it with
 * the fingerprint it was taken in with. A file whose bytes differ but whose size and
 * modified time don't is damaged; one modified since is changed. Files added
 * since aren't part of the accession, so they aren't read. What's read is
 * kept as each file's fingerprint, and the check is kept in the catalog.
 * Nothing on disk changes.
 */
export async function readFolder(accession: Accession, copy: Copy, catalog: Catalog, context: Context = {}) {
  {
    const folder = await folderOf(accession, catalog, copy), drive = await driveOf(folder);
    const files = catalog.listedFiles(copy.tip), problems: Problem[] = [], read = { files: 0, bytes: 0 };
    const total = files.reduce((n, f) => n + f.size, 0);
    let done = 0, bytes = 0, reported = 0, pending: (Fingerprint & { path: string })[] = [];
    const report = () => {
      if (Date.now() - reported < 200) return;
      reported = Date.now();
      context.onActivity?.(`Checking ${tilde(folder)}: ${count(done)} of ${count(files.length)} ${plural('files', files.length)}`, String(bytes), String(total));
    };
    const one = async (file: typeof files[number]) => {
      context.signal?.throwIfAborted();
      const abs = join(folder, file.path), before = await lstat(abs, { bigint: true }).catch(() => undefined);
      const wrong = (reason: string) => { problems.push({ path: file.path, reason }); };
      if (!before?.isFile()) return wrong('missing');
      if (Number(before.size) !== file.size) return wrong('changed');
      // Reading a file that's in iCloud and not downloaded would download it.
      if (process.platform === 'darwin' && file.size > 0 && before.blocks === 0n) return wrong('not downloaded');
      const hash = createHash('sha256');
      try {
        for await (const chunk of createReadStream(abs, { highWaterMark: 1024 * 1024, signal: context.signal })) { hash.update(chunk); bytes += chunk.length; report(); }
      } catch (error) {
        if ((error as Error).name === 'AbortError') throw error;
        return wrong('unreadable');
      }
      const after = await lstat(abs, { bigint: true }).catch(() => undefined);
      if (!after || after.mtimeNs !== before.mtimeNs || after.size !== before.size) return wrong('changed');
      const sha256 = hash.digest('hex');
      read.files++; read.bytes += file.size;
      pending.push({ path: onDrive(drive, abs), size: file.size, mtimeNs: String(before.mtimeNs), sha256 });
      if (pending.length >= 500) { catalog.saveFingerprints(drive.id, pending); pending = []; }
      // Same size and modified time but other bytes: nothing wrote it, so the bytes changed on their own.
      if (sha256 !== file.sha256) wrong(Math.abs(Number(before.mtimeNs / 1000000n) - file.modified) <= 1 ? 'damaged' : 'changed');
    };
    const queue = [...files];
    try {
      await Promise.all(Array.from({ length: Math.min(AT_ONCE, queue.length) }, async () => {
        for (let file = queue.shift(); file; file = queue.shift()) { await one(file); done++; report(); }
      }));
    } finally { catalog.saveFingerprints(drive.id, pending); }
    problems.sort((a, b) => a.path < b.path ? -1 : 1);
    const at = new Date().toISOString();
    catalog.recordCheck({ number: accession.number, tip: copy.tip, at, files: files.length, bytes: total, problems });
    const damaged = problems.some(p => p.reason === 'damaged');
    return { status: damaged ? 'damaged' as const : problems.length ? 'changed' as const : 'ok' as const, read, problems };
  }
}
