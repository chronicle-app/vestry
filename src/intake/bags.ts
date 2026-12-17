import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Bag, ListedFile } from '../catalog/db.js';

/** How many files a bag names as examples of what's wrong. */
const EXAMPLES = 10;
/** A manifest's path as BagIt writes it, with CR, LF, and % percent-encoded. */
const decode = (path: string) => path.replace(/%0A/gi, '\n').replace(/%0D/gi, '\r').replace(/%25/g, '%');

/**
 * The BagIt bags in a folder being taken in, each known by its bagit.txt, as
 * an export is known by its files, and what its SHA-256 manifest makes of the
 * fingerprints just read. A bag is a folder like any other: its files are
 * taken in as they are, and its manifest is only compared with them. A
 * manifest that changed since it was fingerprinted isn't read.
 */
export async function bagsIn(root: string, files: ListedFile[]): Promise<Bag[]> {
  const byPath = new Map(files.map(f => [f.path, f])), bags: Bag[] = [];
  for (const declaration of files.filter(f => f.path === 'bagit.txt' || f.path.endsWith('/bagit.txt'))) {
    const path = declaration.path === 'bagit.txt' ? '' : declaration.path.slice(0, -'/bagit.txt'.length);
    const inBag = (rest: string) => path ? `${path}/${rest}` : rest;
    const bag: Bag = { path, status: 'unchecked', files: 0, matched: 0, mismatched: 0, missing: 0, unlisted: 0, examples: [] };
    bags.push(bag);
    const manifest = byPath.get(inBag('manifest-sha256.txt'));
    const text = manifest && await readFile(join(root, manifest.path)).catch(() => undefined);
    if (!text || createHash('sha256').update(text).digest('hex') !== manifest.sha256) continue;
    const listed = new Set<string>(), wrong = (file: string, reason: Bag['examples'][number]['reason']) => {
      bag[reason]++;
      if (bag.examples.length < EXAMPLES) bag.examples.push({ path: file, reason });
    };
    for (const line of text.toString('utf8').split(/\r?\n/)) {
      const match = /^([0-9a-fA-F]{64})[ \t]+(.+)$/.exec(line);
      if (!match) continue;
      const file = decode(match[2]), found = byPath.get(inBag(file));
      listed.add(file); bag.files++;
      if (!found) wrong(file, 'missing');
      else if (found.sha256 !== match[1].toLowerCase()) wrong(file, 'mismatched');
      else bag.matched++;
    }
    const payload = files.filter(f => f.path.startsWith(inBag('data/')));
    // A bag Vestry packed keeps its payload in data.zip, where the manifest's files can't be compared.
    if (!payload.length && byPath.has(inBag('data.zip')) && bag.missing === bag.files) {
      Object.assign(bag, { status: 'packed', missing: 0, examples: [] });
      continue;
    }
    for (const f of payload) if (!listed.has(path ? f.path.slice(path.length + 1) : f.path)) wrong(path ? f.path.slice(path.length + 1) : f.path, 'unlisted');
    bag.status = bag.mismatched ? 'damaged' : bag.missing || bag.unlisted ? 'incomplete' : 'complete';
  }
  return bags;
}
