import { execFile } from 'node:child_process';
import { basename, relative, sep } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

/**
 * The drive a path is on, known by something that stays the same when it's
 * mounted somewhere else: a volume's UUID, a network share's address, or, when
 * neither can be found, where it's mounted.
 */
export interface Drive {
  /** `uuid:…`, `share:host/share`, or `mount:/path`. */
  id: string;
  /** What a person calls it: the volume's name, or its share's. */
  name: string;
  /** Where it's mounted now. */
  mount: string;
  kind: 'local' | 'network' | 'unknown';
}

const known = new Map<string, Promise<Drive>>();

/** Where a path's drive is mounted, and what's mounted there, from `df`. */
async function mounted(path: string): Promise<{ source: string; mount: string }> {
  const { stdout } = await run('df', ['-P', path], { encoding: 'utf8' });
  const row = stdout.trim().split('\n').at(-1) ?? '';
  const match = /^(.*?)\s+\d+\s+\d+\s+\d+\s+\d+%\s+(.+)$/.exec(row);
  if (!match) throw new Error(`Can't read where ${path} is mounted`);
  return { source: match[1], mount: match[2] };
}

/** A local volume's UUID and name, from `diskutil` on a Mac or `findmnt` elsewhere. */
async function volume(mount: string): Promise<{ uuid?: string; name?: string }> {
  try {
    if (process.platform === 'darwin') {
      const { stdout } = await run('diskutil', ['info', mount], { encoding: 'utf8' });
      const field = (name: string) => new RegExp(`^\\s*${name}:\\s+(.+)$`, 'm').exec(stdout)?.[1].trim();
      return { uuid: field('Volume UUID'), name: field('Volume Name') };
    }
    const { stdout } = await run('findmnt', ['-n', '-o', 'UUID,LABEL', '--target', mount], { encoding: 'utf8' });
    const [uuid, ...label] = stdout.trim().split(/\s+/);
    return { uuid: uuid || undefined, name: label.join(' ') || undefined };
  } catch { return {}; }
}

/**
 * The drive `path` is on. A network share is named by its host and share,
 * without the user, so it's the same drive whoever mounts it. Looked up once
 * per mount for as long as the process runs.
 */
export async function driveOf(path: string): Promise<Drive> {
  const { source, mount } = await mounted(path);
  let drive = known.get(mount);
  if (!drive) {
    drive = (async (): Promise<Drive> => {
      const share = /^\/\/(?:[^@/]+@)?([^/]+)\/(.+)$/.exec(source) ?? /^([^:/]+):(\/.+)$/.exec(source);
      if (share) {
        const name = decodeURIComponent(share[2]).replace(/^\/+/, '');
        return { id: `share:${share[1].toLowerCase()}/${name}`, name: basename(name) || name, mount, kind: 'network' };
      }
      const { uuid, name } = await volume(mount);
      const label = name ?? (basename(mount) || mount);
      return uuid ? { id: `uuid:${uuid.toUpperCase()}`, name: label, mount, kind: 'local' } : { id: `mount:${mount}`, name: label, mount, kind: 'unknown' };
    })();
    known.set(mount, drive);
    drive.catch(() => known.delete(mount));
  }
  return drive;
}

/** A path as its drive knows it: from the mount, with `/` between folders. */
export const onDrive = (drive: Drive, path: string) => relative(drive.mount, path).split(sep).join('/');

/** For a path that isn't there now, the name of the drive it was on, as far as the path says. */
export function driveName(path: string): string {
  const parts = path.split(sep).filter(Boolean);
  // /Volumes/NAME on a Mac; /media/USER/NAME, /run/media/USER/NAME, or /mnt/NAME elsewhere.
  const name = parts[0] === 'Volumes' ? parts[1] : parts[0] === 'media' ? parts[2] : parts[0] === 'run' && parts[1] === 'media' ? parts[3] : parts[0] === 'mnt' ? parts[1] : undefined;
  return name ?? 'this computer';
}
