import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

/** What a command gets besides its arguments: the catalog's folder, a way to stop it, and somewhere to say what it's doing. */
export interface Context {
  home?: string; signal?: AbortSignal;
  onActivity?: (message: string, bytes?: string, total?: string) => void;
}

/** Vestry's folder: the one given, or the platform's application-data folder. */
export function homePath(value?: string): string {
  if (value) return resolve(value);
  if (process.platform === 'darwin') return join(homedir(), 'Library/Application Support/Vestry');
  if (process.platform === 'win32') return join(process.env.APPDATA ?? homedir(), 'Vestry');
  return join(process.env.XDG_DATA_HOME ?? join(homedir(), '.local/share'), 'vestry');
}
