import { createHash } from 'node:crypto';
import type { ListedFile, ListedFolder } from '../catalog/db.js';

// Named from when Arca was Vestry. The name is hashed into every tip, so it stays.
const PREFIX = 'vestry-folder-v1:sha256:';
const parent = (path: string) => path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
const leaf = (path: string) => path.slice(path.lastIndexOf('/') + 1);
const name = (text: string) => Buffer.from(text.normalize('NFC'));
const depth = (path: string) => path ? path.split('/').length : 0;

interface Entry { name: string; folder: boolean; size: number; digest: Buffer }

/**
 * A hash for each folder, from the names, sizes, and fingerprints of
 * everything in it, folders and files alike. Two folders with the same files
 * under the same names have the same hash, wherever they are and whenever
 * the files were modified, so a folder already held is one lookup. Names are
 * compared in Unicode NFC, since drives spell accents differently. The hash of
 * `''`, the accession itself, is its tip.
 */
export function folderHashes(files: ListedFile[], folders: string[] = []): ListedFolder[] {
  const contents = new Map<string, Entry[]>([['', []]]);
  const add = (path: string) => {
    for (let at = path; at && !contents.has(at); at = parent(at)) contents.set(at, []);
  };
  for (const folder of folders) add(folder);
  for (const file of files) add(parent(file.path));
  for (const file of files) contents.get(parent(file.path))!.push({ name: leaf(file.path), folder: false, size: file.size, digest: Buffer.from(file.sha256, 'hex') });

  // Deepest first, so each folder's hash is known before its parent's.
  const order = [...contents.keys()].sort((a, b) => depth(b) - depth(a) || (a < b ? -1 : 1));
  const out: ListedFolder[] = [], totals = new Map<string, { files: number; bytes: number }>();
  for (const path of order) {
    const entries = contents.get(path)!;
    entries.sort((a, b) => Buffer.compare(name(a.name), name(b.name)) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const hash = createHash('sha256').update('vestry-folder-v1\n');
    const count = Buffer.alloc(8); count.writeBigUInt64BE(BigInt(entries.length)); hash.update(count);
    let fileCount = 0, bytes = 0;
    for (const entry of entries) {
      const text = name(entry.name), length = Buffer.alloc(4), size = Buffer.alloc(8);
      length.writeUInt32BE(text.length); size.writeBigUInt64BE(BigInt(entry.size));
      hash.update(Buffer.from([entry.folder ? 1 : 0])).update(length).update(text).update(size).update(entry.digest);
      if (entry.folder) { const inner = totals.get(path ? `${path}/${entry.name}` : entry.name)!; fileCount += inner.files; bytes += inner.bytes; }
      else { fileCount++; bytes += entry.size; }
    }
    const digest = hash.digest();
    totals.set(path, { files: fileCount, bytes });
    out.push({ path, hash: PREFIX + digest.toString('hex'), files: fileCount, bytes });
    if (path) contents.get(parent(path))!.push({ name: leaf(path), folder: true, size: bytes, digest });
  }
  return out.reverse();
}

/** The tip of these files: the hash of the folder that holds them all. */
export const tipOf = (folders: ListedFolder[]) => folders.find(folder => folder.path === '')!.hash;
