import { createReadStream } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { copyAvailability } from './accessions.js';
import { Catalog, type Accession, type Copy } from './catalog/db.js';
import { ArcaError, usage } from './errors.js';
import { homePath, type Context } from './home.js';
import { count, pathArg, plural, tilde } from './output/index.js';

// The parts of @chronicle.app/porter this uses. Porter isn't released, so it's
// loaded when `preserve` runs and Arca builds and works without it.
interface PorterBlobs {
  put(source: Uint8Array | AsyncIterable<Uint8Array>, options?: { expect?: string }): Promise<{ cid: string; size: number }>;
  get(cid: string): Promise<{ stream: AsyncIterable<Uint8Array>; size: number } | undefined>;
  size(cid: string): Promise<number | undefined>;
  index: {
    backfill(tier: string): { blobs: number; bytes: number }; replicas(cid: string): { tier: string; state: string }[];
    cids(): Iterable<string>; blob(cid: string): { size: number } | undefined; totals(): { blobs: number; bytes: number };
    counts(): { tier: string; state: string; blobs: number; bytes: number }[];
  };
}
export interface PorterStore { root: string; local: PorterBlobs; close(): void }
interface PorterLib {
  Porter: { open(options: { root?: string }): Promise<PorterStore> };
  defaultRoot(): string;
  FsByteStore: new (root: string) => unknown;
  Replicator: new (local: PorterBlobs, remotes: { name: string; store: unknown }[], options?: { concurrency?: number }) => { runOnce(): Promise<{ uploaded: number; failed: number; paused: string[] }> };
}

/** Porter, from Arca's own modules, or from the built checkout `ARCA_PORTER` names. */
export async function loadPorter(): Promise<PorterLib> {
  const checkout = process.env.ARCA_PORTER;
  const from = checkout ? pathToFileURL(join(resolve(checkout), 'dist', 'src', 'index.js')).href : '@chronicle.app/porter';
  try { return await import(from) as PorterLib; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ERR_MODULE_NOT_FOUND') throw error;
    throw new ArcaError('PORTER_MISSING', checkout ? `Porter isn't built at ${tilde(checkout)}` : 'Porter isn\'t installed', 4, {},
      checkout ? 'Run `npm run build` in that checkout.' : 'It isn\'t released yet. Set `ARCA_PORTER` to a built checkout of it.');
  }
}

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';
/** A fingerprint as Porter names it: a DASL CID, which is the same SHA-256 spelled as CIDv1, raw, base32. */
export function cidOf(sha256: string): string {
  let out = 'b', bits = 0, value = 0;
  for (const byte of Buffer.concat([Buffer.from([0x01, 0x55, 0x12, 0x20]), Buffer.from(sha256, 'hex')])) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += BASE32[(value >>> (bits - 5)) & 31]; bits -= 5; }
    value &= (1 << bits) - 1;
  }
  return bits ? out + BASE32[(value << (5 - bits)) & 31] : out;
}

/** The tier name blobs are queued under for `--mirror`. */
const MIRROR = 'mirror';
const AT_ONCE = 4;

export type File = { path: string; size: number; sha256: string };
/** A file that couldn't be deposited or read back, and why. */
export type Problem = { path: string; reason: 'changed' | 'missing' | 'damaged' };
interface Deposited {
  number: string; name: string; path: string; tip: string;
  /** `preserved` once a remote has a checked copy of every file; `local` while Porter's own copy is the only one. */
  status: 'preserved' | 'local' | 'changed' | 'unplugged';
  files: number; bytes: number;
  /** Blobs written this time, and the files whose bytes Porter had already. */
  new: { blobs: number; bytes: number }; held: { files: number; bytes: number };
  manifest?: string; remote?: string; problems?: Problem[];
}

/** The remote that has a checked copy of every one of these blobs, if one does. */
export function remoteWith(cids: string[], porter: PorterStore): string | undefined {
  let tiers: Set<string> | undefined;
  for (const cid of cids) {
    const checked = new Set(porter.local.index.replicas(cid).filter(r => r.state === 'verified').map(r => r.tier));
    tiers = tiers ? new Set([...tiers].filter(tier => checked.has(tier))) : checked;
    if (!tiers.size) return undefined;
  }
  return tiers && [...tiers].sort()[0];
}

/**
 * What a tip's files are, as one blob: enough to rebuild the folder from Porter alone. The same tip always makes the same blob,
 * so its format keeps the name it had when Arca was Vestry.
 */
export const manifestOf = (tip: string, files: File[]) => Buffer.from(JSON.stringify({ format: 'vestry-tip-v1', tip, files: files.map(({ path, size, sha256 }) => ({ path, size, sha256 })) }) + '\n');

/** Run `work` over `items`, a few at a time. */
export async function each<T>(items: T[], work: (item: T) => Promise<void>, atOnce = AT_ONCE): Promise<void> {
  const queue = [...items];
  await Promise.all(Array.from({ length: Math.min(atOnce, queue.length) }, async () => { for (let item = queue.shift(); item; item = queue.shift()) await work(item); }));
}

/**
 * Put an accession's files in Porter, each under the CID its fingerprint
 * spells. Porter hashes the bytes as it writes them and refuses any that
 * don't match, so a file that changed since it was fingerprinted stops the
 * deposit. Files Porter has already aren't read, so a folder is only
 * needed for what's new: the first copy that's there and holds the files as
 * they are now. What's in Porter is recorded as a copy of the accession.
 */
async function depositOne(a: Accession, files: File[], porter: PorterStore, catalog: Catalog, context: Context): Promise<Deposited> {
  const copies = catalog.copies(a.number), mounts = catalog.mounts();
  let source: Copy | undefined;
  for (const copy of copies) if (!source && copy.kind === 'folder' && copy.tip === a.tip && await copyAvailability(copy, mounts) === 'available') source = copy;
  const from = source?.location ?? a.location;
  const base = { number: a.number, name: a.name, path: from, tip: a.tip, files: files.length, bytes: files.reduce((n, f) => n + f.size, 0) };
  const held = { files: 0, bytes: 0 }, fresh = { blobs: 0, bytes: 0 }, problems: Problem[] = [];
  const wanted = new Map<string, File>();
  for (const file of files) {
    const cid = cidOf(file.sha256);
    if (wanted.has(cid) || await porter.local.size(cid) !== undefined) { held.files++; held.bytes += file.size; }
    else wanted.set(cid, file);
  }
  const recorded = copies.find(copy => copy.kind === 'porter' && copy.location === porter.root && copy.tip === a.tip);
  if (!wanted.size && recorded) return { ...base, status: 'local', new: fresh, held, manifest: recorded.manifest };
  if (wanted.size && !source) return { ...base, status: 'unplugged', new: fresh, held };

  let done = 0, read = 0;
  const total = [...wanted.values()].reduce((n, f) => n + f.size, 0);
  const say = () => context.onActivity?.(`Preserving ${a.number}: ${count(done)} of ${count(wanted.size)} ${plural('files', wanted.size)}`, String(read), String(total));
  say();
  await each([...wanted], async ([cid, file]) => {
    context.signal?.throwIfAborted();
    try {
      const result = await porter.local.put(createReadStream(join(from, file.path), { highWaterMark: 1024 * 1024, signal: context.signal }), { expect: cid });
      fresh.blobs++; fresh.bytes += result.size;
    } catch (error) {
      const e = error as NodeJS.ErrnoException;
      if (e.name === 'IntegrityError') problems.push({ path: file.path, reason: 'changed' });
      else if (e.code === 'ENOENT') problems.push({ path: file.path, reason: 'missing' });
      else throw error;
    }
    done++; read += file.size; say();
  });
  if (problems.length) return { ...base, status: 'changed', new: fresh, held, problems: problems.sort((x, y) => x.path < y.path ? -1 : 1) };
  const { cid: manifest } = await porter.local.put(manifestOf(a.tip, files));
  catalog.saveCopy({ number: a.number, kind: 'porter', drive: '', driveName: 'Porter', path: porter.root, location: porter.root, tip: a.tip, manifest });
  return { ...base, status: 'local', new: fresh, held, manifest };
}

/**
 * Preserve accessions: put their files in Porter, the one numbered or every
 * accession that isn't preserved yet. An accession is preserved once a
 * remote has a checked copy of every file; until then it's `local`, with
 * Porter's copy the only one. With `mirror`, every blob is copied on to a
 * second folder through Porter's upload queue, and that folder counts as a
 * remote. Nothing in the accessioned folders changes.
 */
export async function preserve(number: string | undefined, context: Context & { porter?: string; mirror?: string } = {}): Promise<Record<string, unknown>> {
  const lib = await loadPorter(), catalog = Catalog.open(homePath(context.home));
  let porter: PorterStore | undefined;
  try {
    const one = number === undefined ? undefined : catalog.accession(number);
    if (number !== undefined && !one) throw usage(`No accession numbered ${number}`, 'Run `arca list` to see the accessions.');
    porter = await lib.Porter.open({ root: context.porter && resolve(context.porter) });
    const store = porter.root, accessions: Deposited[] = [];
    for (const a of one ? [one] : catalog.accessions()) {
      if (one || !catalog.copies(a.number).some(copy => copy.kind === 'remote' && copy.drive === store && copy.tip === a.tip)) accessions.push(await depositOne(a, catalog.tipFiles(a.tip), porter, catalog, context));
    }
    const [only] = accessions;
    if (one && only.status === 'unplugged') throw new ArcaError('RESOURCE_UNAVAILABLE', `${only.number}'s folder isn't there: ${tilde(only.path)}`, 4, { number: only.number, path: only.path }, `Plug in ${one.driveName}, then run this again.`);
    if (one && only.problems) {
      const [first] = only.problems, rest = only.problems.length - 1, also = rest ? `, and ${count(rest)} more ${plural('files', rest)} too` : '';
      throw new ArcaError('FILES_CHANGED', `${count(only.problems.length)} ${plural('files', only.problems.length)} changed since ${only.number} was fingerprinted`, 3, { number: only.number, problems: only.problems },
          `${first.path} ${first.reason === 'missing' ? 'is gone' : 'doesn\'t match its fingerprint'}${also}. Run \`arca accession ${pathArg(only.path)}\` to take the folder in as it is now, then preserve it again.`);
    }
    let mirror: Record<string, unknown> | undefined;
    if (context.mirror) {
      const path = resolve(context.mirror);
      context.onActivity?.(`Copying blobs to ${tilde(path)}`);
      const queued = porter.local.index.backfill(MIRROR);
      const sent = await new lib.Replicator(porter.local, [{ name: MIRROR, store: new lib.FsByteStore(path) }], { concurrency: 8 }).runOnce();
      mirror = { path, queued: queued.blobs, uploaded: sent.uploaded, failed: sent.failed };
    }
    for (const a of accessions) {
      if (!a.manifest) continue;
      const remote = remoteWith([...new Set(catalog.tipFiles(a.tip).map(file => cidOf(file.sha256))), a.manifest], porter);
      if (!remote) continue;
      catalog.saveCopy({ number: a.number, kind: 'remote', drive: store, driveName: remote, path: remote, location: remote, tip: a.tip });
      Object.assign(a, { status: 'preserved', remote });
    }
    const bad = accessions.some(a => a.problems || a.status === 'unplugged') || Number(mirror?.failed) > 0;
    return { status: accessions.every(a => a.status === 'preserved') ? 'preserved' : 'local', porter: store, accessions, ...(mirror && { mirror }), exitCode: bad ? 1 : 0 };
  } finally { porter?.close(); catalog.close(); }
}
