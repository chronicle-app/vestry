import { lstat } from 'node:fs/promises';
import { basename } from 'node:path';
import { Catalog } from '../catalog/db.js';
import { driveName, driveOf, onDrive } from '../catalog/drives.js';
import { within } from '../fs-util.js';
import { homePath, type Context } from '../home.js';
import { day } from '../output/index.js';
import { Choices } from '../survey/choices.js';
import { findFolder, savedWalks } from '../survey/walk.js';

/** A folder marked accession or unsure in a survey, waiting for intake. */
export interface Task {
  path: string; name: string; mark: 'accession' | 'unsure'; markedAt: string; note?: string;
  /** The drive it's on, and whether it's there now. */
  drive: string; available: boolean;
  /** Its size when it was last walked, if a survey walked it. */
  bytes: number | null; files: number | null;
  /** Folders marked accession or unsure inside it: decided along with it. */
  inside: { path: string; mark: 'accession' | 'unsure' }[];
  /** Files below it that have a fingerprint already, when it's there to look. */
  fingerprinted: { files: number; bytes: number } | null;
}

/**
 * What intake has to do: every folder marked accession or unsure, in every
 * survey, that isn't an accession yet or held by one. A marked folder inside
 * another is decided with it. Folders on drives that are plugged in come
 * first, then the most recently marked. `within` keeps to one folder.
 */
export async function intakeQueue(context: Context & { within?: string } = {}): Promise<{ tasks: Task[]; today: { accessioned: number; held: number } }> {
  const home = homePath(context.home), choices = await Choices.load(home), catalog = Catalog.open(home);
  try {
    const accessions = catalog.accessions(), held = catalog.held(), today = day(new Date());
    const done = [...catalog.copies().filter(copy => copy.kind === 'folder').map(copy => copy.location), ...held.map(h => h.location)];
    const marks = choices.all().filter(mark => !mark.files && (mark.choice === 'accession' || mark.choice === 'unsure'))
      .filter(mark => !context.within || within(mark.path, context.within))
      .filter(mark => !done.some(path => within(mark.path, path)));
    const walks = await savedWalks(home);
    const tasks: Task[] = [];
    for (const mark of marks) {
      const outer = tasks.find(task => within(mark.path, task.path));
      if (outer) { outer.inside.push({ path: mark.path, mark: mark.choice as Task['mark'] }); continue; }
      const available = !!(await lstat(mark.path).catch(() => undefined))?.isDirectory();
      const drive = available ? await driveOf(mark.path).catch(() => undefined) : undefined;
      const walk = walks.filter(w => within(mark.path, w.root.path)).sort((a, b) => b.walkedAt.localeCompare(a.walkedAt))[0];
      const folder = walk && findFolder(walk.root, mark.path);
      tasks.push({
        path: mark.path, name: basename(mark.path), mark: mark.choice as Task['mark'], markedAt: mark.at, ...(mark.note && { note: mark.note }),
        drive: drive?.name ?? driveName(mark.path), available,
        bytes: folder?.path === mark.path ? folder.bytes : null, files: folder?.path === mark.path ? folder.files : null,
        inside: [], fingerprinted: drive ? catalog.fingerprintedUnder(drive.id, onDrive(drive, mark.path)) : null,
      });
    }
    // Marks are read in path order, so one inside another always comes after it. Then plugged in first, newest first.
    tasks.sort((a, b) => Number(b.available) - Number(a.available) || b.markedAt.localeCompare(a.markedAt) || a.path.localeCompare(b.path));
    return {
      tasks,
      today: { accessioned: accessions.filter(a => day(new Date(a.accessionedAt)) === today).length, held: held.filter(h => day(new Date(h.at)) === today).length },
    };
  } finally { catalog.close(); }
}
