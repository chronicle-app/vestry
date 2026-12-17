import { mkdir, rename } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { exists } from './fs-util.js';

/** What a command gets besides its arguments: the catalog's folder, a way to stop it, and somewhere to say what it's doing. */
export interface Context {
  home?: string; signal?: AbortSignal;
  onActivity?: (message: string, bytes?: string, total?: string) => void;
}

/** The platform's application-data folder for a name: `Arca` on macOS and Windows, `arca` under XDG. */
function appData(name: string): string {
  if (process.platform === 'darwin') return join(homedir(), 'Library/Application Support', name);
  if (process.platform === 'win32') return join(process.env.APPDATA ?? homedir(), name);
  return join(process.env.XDG_DATA_HOME ?? join(homedir(), '.local/share'), name.toLowerCase());
}

/** Arca's folder: the one given, or the platform's application-data folder. */
export function homePath(value?: string): string {
  return value ? resolve(value) : appData('Arca');
}

/**
 * Arca was called Vestry, and kept its catalog in a Vestry folder. If that
 * folder is there and Arca's isn't, move it, and rename the catalog in it.
 * Returns where it moved from and to, or nothing when there was nothing to move.
 */
export async function moveVestryHome(): Promise<{ from: string; to: string } | undefined> {
  const from = appData('Vestry'), to = homePath();
  if (await exists(to) || !await exists(from)) return undefined;
  await mkdir(dirname(to), { recursive: true });
  await rename(from, to);
  for (const suffix of ['', '-wal', '-shm']) {
    const old = join(to, `vestry-catalog.sqlite${suffix}`);
    if (await exists(old)) await rename(old, join(to, `arca-catalog.sqlite${suffix}`));
  }
  return { from, to };
}
