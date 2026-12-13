import type { Examined } from './accession.js';
import type { Listing, Out, Unread } from './fingerprint.js';

/**
 * Something in a folder being taken in, as its tree shows it: a file or a
 * folder, by its path from the folder, `''` for the folder itself. What's
 * taken in has a size; what's left out has why, and what's weeded says so.
 */
interface Base { path: string; name: string; out?: Out; weeded?: true }
export interface FileNode extends Base {
  type: 'file'; size: number; modified?: number;
  /** Its fingerprint, once it's read. */
  sha256?: string;
  /** Why it couldn't be read. */
  unread?: Unread['reason'];
  /** The other accessions with the same bytes. */
  holders?: string[];
}
export interface FolderNode extends Base {
  type: 'folder'; children: Node[];
  /** The hash of what's in it, once it's all fingerprinted. */
  hash?: string;
  /** What's taken in below it: files, their bytes, and when they were modified. */
  files: number; bytes: number; oldest?: number; newest?: number;
  /** Below it: files that couldn't be read, things left out, and files other accessions hold. */
  unread: number; leftOut: number; shared: number;
}
export type Node = FileNode | FolderNode;

const folder = (path: string, name: string): FolderNode => ({ type: 'folder', path, name, children: [], files: 0, bytes: 0, unread: 0, leftOut: 0, shared: 0 });
const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1);
const parentOf = (path: string) => path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
/** What's taken in first, largest first; then what's left out, then what's weeded, each by name. */
const rank = (n: Node) => n.weeded ? 2 : n.out ? 1 : 0;
const sizeOf = (n: Node) => n.type === 'file' ? n.size : n.bytes;

/**
 * The tree of what's in a folder, from its listing and, once it's
 * fingerprinted, what that found. Each folder knows what's taken in below it.
 */
export function treeOf(name: string, listing: Listing, examined?: Examined): FolderNode {
  const root = folder('', name), folders = new Map<string, FolderNode>([['', root]]);
  const folderAt = (path: string): FolderNode => {
    let found = folders.get(path);
    if (!found) { found = folder(path, nameOf(path)); folderAt(parentOf(path)).children.push(found); folders.set(path, found); }
    return found;
  };
  for (const path of listing.folders) folderAt(path);
  const read = new Map(examined?.files.map(f => [f.path, f])), unread = new Map(examined?.read.unread.map(u => [u.path, u.reason]));
  for (const f of listing.files) {
    const known = read.get(f.path), holders = examined?.holders.get(f.path);
    folderAt(parentOf(f.path)).children.push({
      type: 'file', path: f.path, name: nameOf(f.path), size: f.size, modified: f.modified,
      ...(known && known.size === f.size && { sha256: known.sha256 }), ...(unread.has(f.path) && { unread: unread.get(f.path) }), ...(holders?.length && { holders }),
    });
  }
  for (const out of listing.leftOut) {
    if (out.path === '.') { root.out = out; continue; }
    if (out.folder) { const node = folderAt(out.path); node.out = out; continue; }
    folderAt(parentOf(out.path)).children.push({ type: 'file', path: out.path, name: nameOf(out.path), size: 0, out });
  }
  for (const noise of listing.noise) {
    const node: Node = noise.folder ? { ...folder(noise.path, nameOf(noise.path)), weeded: true } : { type: 'file', path: noise.path, name: nameOf(noise.path), size: noise.size, weeded: true };
    folderAt(parentOf(noise.path)).children.push(node);
  }
  const hashes = new Map(examined?.folders.map(f => [f.path, f.hash]));

  const total = (node: FolderNode) => {
    if (hashes.has(node.path) && !node.out && !node.weeded) node.hash = hashes.get(node.path);
    for (const child of node.children) {
      if (child.type === 'folder') {
        total(child);
        node.files += child.files; node.bytes += child.bytes; node.unread += child.unread; node.leftOut += child.leftOut + (child.out ? 1 : 0); node.shared += child.shared;
        if (child.oldest !== undefined) { node.oldest = Math.min(node.oldest ?? Infinity, child.oldest); node.newest = Math.max(node.newest ?? -Infinity, child.newest!); }
      } else if (child.out) node.leftOut++;
      else if (!child.weeded) {
        if (child.unread) { node.unread++; continue; }
        node.files++; node.bytes += child.size;
        if (child.holders) node.shared++;
        if (child.modified !== undefined) { node.oldest = Math.min(node.oldest ?? Infinity, child.modified); node.newest = Math.max(node.newest ?? -Infinity, child.modified); }
      }
    }
    node.children.sort((a, b) => rank(a) - rank(b) || sizeOf(b) - sizeOf(a) || (a.name < b.name ? -1 : 1));
  };
  total(root);
  return root;
}

/** A line of the tree: what it shows, how deep, and the tree lines to its left. */
export interface TreeRow { node: Node; depth: number; lasts: boolean[]; open: boolean }

/** Whether a node opens to show what's in it. */
export const opens = (node: Node): node is FolderNode => node.type === 'folder' && node.children.length > 0;

/** The rows shown: the folder, then what's inside each open folder. */
export function rowsOf(root: FolderNode, expanded: Set<string>): TreeRow[] {
  const out: TreeRow[] = [];
  const visit = (node: Node, depth: number, lasts: boolean[]) => {
    const open = opens(node) && (depth === 0 || expanded.has(node.path));
    out.push({ node, depth, lasts, open });
    if (open) (node as FolderNode).children.forEach((child, i, all) => visit(child, depth + 1, [...lasts, i === all.length - 1]));
  };
  visit(root, 0, []);
  return out;
}

/** The node at a path, if the tree has one. */
export function find(root: FolderNode, path: string): Node | undefined {
  if (!path) return root;
  let at: Node = root;
  for (const part of path.split('/')) {
    if (at.type !== 'folder') return undefined;
    const prefix: string = at.path ? `${at.path}/${part}` : part;
    const next: Node | undefined = at.children.find(child => child.path === prefix);
    if (!next) return undefined;
    at = next;
  }
  return at;
}
