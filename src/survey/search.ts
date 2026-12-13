import { spawn } from 'node:child_process';
import type { Item } from './layout.js';
import type { Folder } from './walk.js';

export interface Found { items: Item[]; total: number }

/**
 * Folders and files whose names hold the query, ignoring case, largest
 * first. Only names the walk kept are searched: not the insides of
 * bundles. At most `limit` are returned; `total` counts them all.
 *
 * A big drive has millions of names, so it searches a few milliseconds at a
 * time and lets keys through in between. Once `signal` aborts it stops, and
 * gives back nothing.
 */
export async function search(root: Folder, query: string, { limit = 500, signal }: { limit?: number; signal?: AbortSignal } = {}): Promise<Found | undefined> {
  const text = query.trim();
  if (!text) return { items: [], total: 0 };
  const pattern = new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
  const size = (item: Item) => item.type === 'file' ? item.size : item.folder.bytes;
  let found: Item[] = [], total = 0;
  // Keep only the largest as it goes, so a one-letter query doesn't hold every name.
  const add = (item: Item) => {
    total++; found.push(item);
    if (found.length > limit * 4) found = found.sort((a, b) => size(b) - size(a)).slice(0, limit);
  };
  const stack = [root];
  for (let slice = performance.now(); stack.length;) {
    const folder = stack.pop()!;
    for (const child of folder.children) {
      if (pattern.test(child.name)) add({ type: 'folder', folder: child });
      stack.push(child);
    }
    for (const [name, bytes, minutes] of folder.entries) if (pattern.test(name)) add({ type: 'file', folder, name, size: bytes, minutes });
    if (performance.now() - slice > 8) {
      await new Promise(resolve => setImmediate(resolve));
      if (signal?.aborted) return undefined;
      slice = performance.now();
    }
  }
  if (signal?.aborted) return undefined;
  return { items: found.sort((a, b) => size(b) - size(a)).slice(0, limit), total };
}

/**
 * Open a file or folder outside the terminal, the way double-clicking it
 * would, or show it in its folder. Nothing waits for the app.
 */
export function openOutside(path: string, reveal = false): Promise<void> {
  const [command, args] = process.platform === 'darwin' ? ['open', reveal ? ['-R', path] : [path]]
    : process.platform === 'win32' ? ['explorer', reveal ? [`/select,${path}`] : [path]]
    : ['xdg-open', [reveal ? path.replace(/\/[^/]*$/, '') || '/' : path]];
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { detached: true, stdio: 'ignore' });
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); resolve(); });
  });
}
