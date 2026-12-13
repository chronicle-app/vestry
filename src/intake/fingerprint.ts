import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readdir, readlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { Catalog, Fingerprint, LeftOut, ListedFile } from '../catalog/db.js';
import { onDrive, type Drive } from '../catalog/drives.js';
import type { Choice, Choices } from '../survey/choices.js';

/** Files and folders that a computer makes on its own, never worth keeping: weeded without asking, unless marked to keep. */
export const NOISE = /^(\.DS_Store|\._.*|\.Spotlight-V100|\.fseventsd|\.Trashes|\.TemporaryItems|\.DocumentRevisions-V100|\.localized|Thumbs\.db|desktop\.ini)$/;
/** Marks that leave a place out of an accession. */
export const OUT: ReadonlySet<Choice | undefined> = new Set<Choice | undefined>(['ignore', 'dispose-later']);

/** A file found below a folder, with what `lstat` said about it before it was read. */
export interface Found { path: string; abs: string; size: number; mtimeNs: bigint; modified: number; blocks: number }
/**
 * Something left out, and why: marked ignore or dispose later, a link, another
 * drive, not a file, or a folder that can't be opened. `folder` is whether
 * it's a folder. `files` means a folder's own files were marked together, as
 * an older survey did. A link has its `target`.
 */
export interface Out extends LeftOut { folder?: true; files?: true; target?: string }
/** What's below a folder: its files, its folders, and what was left out or weeded, by path from the folder. */
export interface Listing {
  root: string; files: Found[]; folders: string[];
  leftOut: Out[];
  /** Files and folders a computer made on its own, how many and their bytes, and each of them. */
  weeded: { files: number; bytes: number };
  noise: { path: string; size: number; folder: boolean }[];
}

/**
 * Every file below `root` that belongs in an accession of it. Places marked
 * ignore or dispose later in survey are left out, unless something inside is
 * marked to come back in. Links aren't followed and the walk stops at other
 * drives; each is listed as left out. Nothing is read but names and sizes.
 */
export async function listFolder(root: string, choices: Choices, signal?: AbortSignal): Promise<Listing> {
  const listing: Listing = { root, files: [], folders: [], leftOut: [], weeded: { files: 0, bytes: 0 }, noise: [] };
  const marks = choices.under(root).filter(mark => mark.path !== root);
  const markAt = (path: string) => choices.get(path)?.choice;
  const markedBelow = (path: string) => marks.some(mark => mark.path.startsWith(path + '/') && !OUT.has(mark.choice));
  const device = (await lstat(root, { bigint: true })).dev;

  async function visit(abs: string, rel: string, outside: boolean): Promise<void> {
    signal?.throwIfAborted();
    let entries;
    try { entries = await readdir(abs, { withFileTypes: true }); }
    catch { listing.leftOut.push({ path: rel || '.', reason: 'unreadable', folder: true }); return; }
    if (rel && !outside) listing.folders.push(rel);
    const looseMark = choices.get(abs, true)?.choice;
    for (const entry of entries.sort((a, b) => a.name < b.name ? -1 : 1)) {
      const path = join(abs, entry.name), relPath = rel ? `${rel}/${entry.name}` : entry.name;
      const own = markAt(path);
      if (NOISE.test(entry.name) && !(own && !OUT.has(own))) {
        if (!outside) try {
          const st = await lstat(path);
          if (st.isFile()) { listing.weeded.files++; listing.weeded.bytes += st.size; }
          listing.noise.push({ path: relPath, size: st.isFile() ? st.size : 0, folder: st.isDirectory() });
        } catch { /* gone */ }
        continue;
      }
      if (entry.isDirectory()) {
        const st = await lstat(path, { bigint: true }).catch(() => undefined);
        if (st && st.dev !== device) { if (!outside) listing.leftOut.push({ path: relPath, reason: 'another drive', folder: true }); continue; }
        const out = own ? OUT.has(own) : outside;
        if (out && !markedBelow(path)) { if (own) listing.leftOut.push({ path: relPath, reason: own, folder: true }); continue; }
        await visit(path, relPath, out);
        continue;
      }
      const mark = own ?? looseMark;
      if (mark ? OUT.has(mark) : outside) {
        if (own) listing.leftOut.push({ path: relPath, reason: own });
        else if (looseMark && !outside) listing.leftOut.push({ path: relPath, reason: looseMark, files: true });
        continue;
      }
      if (entry.isSymbolicLink()) { listing.leftOut.push({ path: relPath, reason: 'link', target: await readlink(path).catch(() => undefined) }); continue; }
      if (!entry.isFile()) { listing.leftOut.push({ path: relPath, reason: 'not a file' }); continue; }
      try {
        const st = await lstat(path, { bigint: true });
        listing.files.push({ path: relPath, abs: path, size: Number(st.size), mtimeNs: st.mtimeNs, modified: Number(st.mtimeMs), blocks: Number(st.blocks) });
      } catch { listing.leftOut.push({ path: relPath, reason: 'unreadable' }); }
    }
  }
  await visit(root, '', false);
  return listing;
}

/** A file that couldn't be fingerprinted, and why. These stop an accession unless it leaves them out. */
export interface Unread { path: string; reason: 'unreadable' | 'changed' | 'not downloaded' }
export interface FingerprintProgress { files: number; totalFiles: number; bytes: number; totalBytes: number; reading?: string }
export interface Fingerprinted {
  files: ListedFile[]; unread: Unread[];
  /** Files read this time, and their bytes; the rest had a fingerprint already. */
  read: { files: number; bytes: number }; known: number;
}

const AT_ONCE = 4;

/**
 * The fingerprint of each file listed: the one kept in the catalog, while the
 * file's size and modified time are the same, or else one read now. A file
 * whose size or modified time changes while it's read isn't trusted. On a Mac,
 * a file with bytes but no blocks on disk is in iCloud and not downloaded;
 * reading it would download it, so it's skipped. Fingerprints are kept as
 * they're read, so an interrupted run picks up where it stopped.
 */
export async function fingerprint(listing: Listing, drive: Drive, catalog: Catalog, options: { signal?: AbortSignal; onProgress?: (progress: FingerprintProgress) => void } = {}): Promise<Fingerprinted> {
  const result: Fingerprinted = { files: [], unread: [], read: { files: 0, bytes: 0 }, known: 0 };
  const progress: FingerprintProgress = { files: 0, totalFiles: listing.files.length, bytes: 0, totalBytes: listing.files.reduce((n, f) => n + f.size, 0) };
  let pending: (Fingerprint & { path: string })[] = [], saved = Date.now(), reported = 0;
  const flush = () => { catalog.saveFingerprints(drive.id, pending); pending = []; saved = Date.now(); };
  const report = (force = false) => { if (force || Date.now() - reported >= 200) { reported = Date.now(); options.onProgress?.({ ...progress }); } };

  async function one(file: Found): Promise<void> {
    options.signal?.throwIfAborted();
    const key = onDrive(drive, file.abs), known = catalog.fingerprint(drive.id, key);
    if (known && known.size === file.size && known.mtimeNs === String(file.mtimeNs)) {
      result.files.push({ path: file.path, size: file.size, sha256: known.sha256, modified: file.modified });
      result.known++;
    } else if (process.platform === 'darwin' && file.size > 0 && file.blocks === 0) {
      result.unread.push({ path: file.path, reason: 'not downloaded' });
    } else {
      progress.reading = file.abs; report();
      const hash = createHash('sha256');
      let size = 0;
      try {
        for await (const chunk of createReadStream(file.abs, { highWaterMark: 1024 * 1024, signal: options.signal })) {
          hash.update(chunk); size += chunk.length; progress.bytes += chunk.length; report();
        }
      } catch (error) {
        if ((error as Error).name === 'AbortError') throw error;
        result.unread.push({ path: file.path, reason: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'changed' : 'unreadable' });
        return;
      }
      const after = await lstat(file.abs, { bigint: true }).catch(() => undefined);
      if (!after || after.mtimeNs !== file.mtimeNs || Number(after.size) !== file.size || size !== file.size) {
        result.unread.push({ path: file.path, reason: 'changed' });
        return;
      }
      const sha256 = hash.digest('hex');
      result.files.push({ path: file.path, size, sha256, modified: file.modified });
      result.read.files++; result.read.bytes += size;
      pending.push({ path: key, size, mtimeNs: String(file.mtimeNs), sha256 });
      if (pending.length >= 500 || Date.now() - saved >= 2000) flush();
      return;
    }
    progress.bytes += file.size;
  }

  const queue = [...listing.files];
  try {
    await Promise.all(Array.from({ length: Math.min(AT_ONCE, queue.length) }, async () => {
      for (let file = queue.shift(); file; file = queue.shift()) { await one(file); progress.files++; report(); }
    }));
  } finally { flush(); }
  report(true);
  result.files.sort((a, b) => a.path < b.path ? -1 : 1);
  result.unread.sort((a, b) => a.path < b.path ? -1 : 1);
  return result;
}
