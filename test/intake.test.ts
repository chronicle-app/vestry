import { afterEach, beforeEach, expect, it } from 'vitest';
import { chmod, cp, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { canonical } from '../src/fs-util.js';
import { folderHashes, tipOf } from '../src/intake/tip.js';

let root: string, home: string, drive: string;
beforeEach(async () => {
  root = await canonical(await mkdtemp(join(tmpdir(), 'vestry-intake-')));
  home = join(root, 'home'); drive = join(root, 'drive');
  await mkdir(join(drive, 'School', 'year1'), { recursive: true }); await mkdir(join(drive, 'School', 'cache'));
  await writeFile(join(drive, 'School', 'year1', 'essay.txt'), 'essay one');
  await writeFile(join(drive, 'School', 'notes.md'), 'notes');
  await writeFile(join(drive, 'School', 'cache', 'junk.bin'), 'junk');
  await writeFile(join(drive, 'School', '.DS_Store'), 'finder');
  await symlink('notes.md', join(drive, 'School', 'link'));
});
afterEach(async () => {
  await chmod(join(drive, 'Locked', 'a.txt'), 0o644).catch(() => {});
  await rm(root, { recursive: true, force: true });
});

const run = (...args: string[]) => spawnSync(process.execPath, ['bin/vestry.js', ...args, '--home', home], { encoding: 'utf8', env: { ...process.env, TZ: 'UTC' } });
const cli = (...args: string[]) => { const child = run(...args, '--json'); return { ...child, result: JSON.parse(child.stdout) }; };
/** Marks as a survey writes them, older spellings and all. */
async function mark(...marks: { path: string; choice?: string; note?: string; at?: string }[]) {
  await mkdir(join(home, 'regions'), { recursive: true });
  await writeFile(join(home, 'regions', 'choices.jsonl'), marks.map(m => JSON.stringify({ at: m.at ?? new Date().toISOString(), ...m })).join('\n') + '\n', { flag: 'a' });
}
/** Every path below a folder, with its bytes and modified time, to show nothing on disk changed. */
async function snapshot(folder: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(folder, { withFileTypes: true, recursive: true })) {
    const path = join(entry.parentPath, entry.name), st = await lstat(path).catch(() => undefined);
    out.push(`${relative(folder, path)} ${entry.isFile() ? (await readFile(path)).toString('base64') : ''} ${st?.mtimeMs ?? ''}`);
  }
  return out.sort();
}
const year = new Date().getFullYear();

it('accessions a folder under a number, leaves out what survey marked, and keeps the number when its files change', async () => {
  await mark({ path: join(drive, 'School'), choice: 'keep', note: 'school work' }, { path: join(drive, 'School', 'cache'), choice: 'toss' });
  const before = await snapshot(drive);
  const first = cli('accession', join(drive, 'School'));
  expect(first.status, first.stdout + first.stderr).toBe(0);
  expect(first.result).toMatchObject({
    command: 'accession', status: 'accessioned', number: `${year}.001`, name: 'School', description: 'school work', files: 2, bytes: 14,
    read: { files: 2, bytes: 14 }, known: 0, weeded: { files: 1 }, tip: expect.stringMatching(/^vestry-folder-v1:sha256:[0-9a-f]{64}$/),
  });
  expect(first.result.leftOut).toEqual([{ path: 'cache', reason: 'dispose-later' }, { path: 'link', reason: 'link' }]);
  expect(await snapshot(drive)).toEqual(before);

  const again = cli('accession', join(drive, 'School')).result;
  expect(again).toMatchObject({ status: 'unchanged', number: `${year}.001`, tip: first.result.tip, read: { files: 0 }, known: 2 });

  await writeFile(join(drive, 'School', 'notes.md'), 'notes, longer');
  const changed = cli('accession', join(drive, 'School')).result;
  expect(changed).toMatchObject({ status: 'updated', number: `${year}.001`, previousTip: first.result.tip, read: { files: 1 } });
  expect(changed.tip).not.toBe(first.result.tip);
});

it('records a folder with an accession\'s files as another copy of it, and a folder in one as held', async () => {
  const school = join(drive, 'School');
  await rm(join(school, 'cache'), { recursive: true }); await rm(join(school, 'link'));
  const accessioned = cli('accession', school).result;
  await cp(school, join(drive, 'School copy'), { recursive: true });
  await cp(join(school, 'year1'), join(drive, 'year1'), { recursive: true });

  const copy = join(drive, 'School copy');
  expect(cli('accession', copy).result).toMatchObject({ status: 'copy', number: accessioned.number, copyOf: 'School', behind: false, copies: 2, tip: accessioned.tip });
  expect(cli('accession', join(drive, 'year1')).result).toMatchObject({ status: 'held', number: accessioned.number, within: 'year1' });
  expect(cli('intake').result.today).toEqual({ accessioned: 1, held: 1 });
  expect(cli('list').result.accessions).toMatchObject([{ number: accessioned.number, copies: 2, availability: 'available' }]);
  expect(cli('show', copy).result).toMatchObject({ number: accessioned.number, copies: [
    { kind: 'folder', location: school, behind: false, availability: 'available' }, { kind: 'folder', location: copy, behind: false, availability: 'available' },
  ] });

  // One copy's files change: the accession moves on, and the other copy is behind, even when it's taken in again.
  await writeFile(join(school, 'new.txt'), 'new');
  const updated = cli('accession', school).result;
  expect(updated).toMatchObject({ status: 'updated', number: accessioned.number });
  expect(cli('accession', copy).result).toMatchObject({ status: 'behind', number: accessioned.number, tip: accessioned.tip, currentTip: updated.tip });
  expect(cli('show', accessioned.number).result).toMatchObject({ tip: updated.tip, location: school, copies: [{ location: school, behind: false }, { location: copy, behind: true }] });
  const looked = cli('check');
  expect(looked.status, looked.stdout).toBe(0);
  expect(looked.result.accessions).toMatchObject([{ status: 'checked', copies: [{ status: 'ok', behind: false }, { status: 'ok', behind: true }] }]);
  // A folder that holds what an accession did before is a copy of it too.
  await cp(copy, join(drive, 'Older'), { recursive: true });
  expect(cli('accession', join(drive, 'Older')).result).toMatchObject({ status: 'copy', number: accessioned.number, behind: true, copies: 3 });

  // Forgetting a copy by its path leaves the accession and its other copies.
  expect(cli('forget', copy).result).toMatchObject({ status: 'forgotten', copy: true, number: accessioned.number, copies: 2 });
  expect(cli('list').result.accessions).toMatchObject([{ number: accessioned.number, copies: 2 }]);
  expect(cli('forget', accessioned.number).result).toMatchObject({ status: 'forgotten', copy: false });
  expect(cli('list').result.accessions).toEqual([]);
});

it('names what a new accession holds whole, and what it shares with others', async () => {
  const inner = cli('accession', join(drive, 'School', 'year1')).result;
  await writeFile(join(drive, 'School', 'year1-copy.txt'), 'essay one');
  const outer = cli('accession', join(drive, 'School')).result;
  expect(outer).toMatchObject({ status: 'accessioned', number: `${year}.002`, contains: [{ number: inner.number, within: 'year1' }] });
  expect(outer.overlap).toEqual([{ number: inner.number, name: 'year1', files: 2, bytes: 18 }]);
});

it('stops at a file it can\'t read, unless told to leave it out', async () => {
  if (process.getuid?.() === 0) return;
  await mkdir(join(drive, 'Locked')); await writeFile(join(drive, 'Locked', 'a.txt'), 'secret'); await writeFile(join(drive, 'Locked', 'b.txt'), 'open');
  await chmod(join(drive, 'Locked', 'a.txt'), 0o000);
  const stopped = cli('accession', join(drive, 'Locked'));
  expect(stopped.status).toBe(4);
  expect(stopped.result.error).toMatchObject({ code: 'FILES_UNREAD', unread: [{ path: 'a.txt', reason: 'unreadable' }] });
  expect(stopped.result.error.hint).toContain(`vestry accession ${join(drive, 'Locked')} --leave-out`);
  const left = cli('accession', join(drive, 'Locked'), '--leave-out');
  expect(left.result).toMatchObject({ status: 'accessioned', files: 1, leftOut: [{ path: 'a.txt', reason: 'unreadable' }] });
});

it('lists every survey\'s accession and unsure marks as one queue, plugged-in drives and recent marks first', async () => {
  await mark(
    { path: join(drive, 'School'), choice: 'keep', at: '2026-11-01T10:00:00Z' },
    { path: join(drive, 'School', 'year1'), choice: 'maybe', at: '2026-11-02T10:00:00Z' },
    { path: join(drive, 'School', 'cache'), choice: 'ignore', at: '2026-11-02T10:00:00Z' },
    { path: join(root, 'gone', 'scans'), choice: 'unsure', at: '2026-11-09T10:00:00Z' },
    { path: join(root, 'later'), choice: 'unsure', at: '2026-11-05T10:00:00Z' },
  );
  await mkdir(join(root, 'later'));
  const queue = cli('intake').result;
  expect(queue.tasks.map((t: { path: string; mark: string; available: boolean }) => [t.path, t.mark, t.available])).toEqual([
    [join(root, 'later'), 'unsure', true], [join(drive, 'School'), 'accession', true], [join(root, 'gone', 'scans'), 'unsure', false],
  ]);
  expect(queue.tasks[1]).toMatchObject({ inside: [{ path: join(drive, 'School', 'year1'), mark: 'unsure' }], fingerprinted: { files: 0 } });
  expect(cli('intake', drive).result.tasks.map((t: { path: string }) => t.path)).toEqual([join(drive, 'School')]);

  cli('accession', join(drive, 'School'));
  expect(cli('intake').result.tasks.map((t: { path: string }) => t.path)).toEqual([join(root, 'later'), join(root, 'gone', 'scans')]);
});

it('fingerprints what\'s waiting once, and reads a file again only when it changes', async () => {
  await mark({ path: join(drive, 'School'), choice: 'accession' });
  const first = cli('intake', '--fingerprint').result;
  expect(first).toMatchObject({ status: 'fingerprinted', files: 3, read: { files: 3 }, unplugged: [] });
  expect(cli('intake').result.tasks[0].fingerprinted).toEqual({ files: 3, bytes: 18 });
  expect(cli('intake', '--fingerprint').result.read).toEqual({ files: 0, bytes: 0 });
  const later = new Date(Date.now() + 60_000);
  await utimes(join(drive, 'School', 'notes.md'), later, later);
  expect(cli('intake', '--fingerprint').result.read).toEqual({ files: 1, bytes: 5 });
  expect(cli('accession', join(drive, 'School')).result).toMatchObject({ status: 'accessioned', read: { files: 0 }, known: 3 });
});

it('shows a folder that\'s an accession in survey, with its number', async () => {
  await mark({ path: join(drive, 'School', 'cache'), choice: 'dispose-later' });
  const accessioned = cli('accession', join(drive, 'School')).result;
  const surveyed = cli('survey', drive).result;
  expect(surveyed.folders).toContainEqual(expect.objectContaining({ path: join(drive, 'School'), choice: 'accession', source: 'accessioned', accession: accessioned.number }));
  expect(surveyed.bytes).toMatchObject({ unsure: 0, ignore: 0, 'dispose-later': 4 });
  // What's taken in is counted apart from what's only marked for it.
  expect(surveyed.bytes.accession).toBe(0);
  expect(surveyed.bytes.accessioned).toBeGreaterThan(0);
});

it('lists accessions, and says when an accession\'s folder isn\'t there', async () => {
  expect(cli('list').result).toMatchObject({ accessions: [] });
  expect(await lstat(join(home, 'vestry-catalog.sqlite')).catch(() => undefined)).toBeUndefined();
  const accessioned = cli('accession', join(drive, 'School')).result;
  expect(cli('list').result.accessions).toEqual([expect.objectContaining({ number: accessioned.number, name: 'School', location: join(drive, 'School'), files: 3, availability: 'available' })]);
  await rename(join(drive, 'School'), join(drive, 'School, moved'));
  expect(cli('list').result.accessions[0]).toMatchObject({ number: accessioned.number, availability: 'missing' });
});

it('prints intake, accession, and list without escape codes when color is off', async () => {
  await mark({ path: join(drive, 'School'), choice: 'accession', note: 'school work' });
  for (const args of [['intake'], ['intake', '--fingerprint'], ['accession', join(drive, 'School')], ['accession', join(drive, 'School')], ['list']]) {
    const child = run(...args, '--color', 'never');
    expect(child.status, child.stderr).toBe(0);
    expect(child.stdout + child.stderr).not.toContain('\x1b');
  }
});

it('hashes a folder by its names and fingerprints, not where it is or when its files changed', () => {
  const sha = (n: number) => n.toString(16).padStart(64, '0');
  const files = [{ path: 'a/x.txt', size: 1, sha256: sha(1), modified: 1 }, { path: 'b.txt', size: 2, sha256: sha(2), modified: 2 }];
  const tip = tipOf(folderHashes(files));
  expect(tipOf(folderHashes(files.map(f => ({ ...f, modified: 99 }))))).toBe(tip);
  expect(tipOf(folderHashes([...files].reverse()))).toBe(tip);
  // Accents spelled either way are the same name.
  const accented = [{ path: 'pièces/x', size: 1, sha256: sha(3), modified: 0 }];
  expect(tipOf(folderHashes(accented.map(f => ({ ...f, path: f.path.normalize('NFD') }))))).toBe(tipOf(folderHashes(accented.map(f => ({ ...f, path: f.path.normalize('NFC') })))));
  expect(tipOf(folderHashes([{ ...files[0], path: 'a/y.txt' }, files[1]]))).not.toBe(tip);
  expect(tipOf(folderHashes(files, ['empty']))).not.toBe(tip);
  const folders = folderHashes(files);
  expect(folders.find(f => f.path === 'a')).toMatchObject({ files: 1, bytes: 1 });
  expect(folders.find(f => f.path === '')).toMatchObject({ files: 2, bytes: 3 });
});

/** Wait until `done` says so, checking every few milliseconds. */
async function until(done: () => boolean, ms = 10_000) {
  for (const start = Date.now(); !done(); await new Promise(resolve => setTimeout(resolve, 10))) if (Date.now() - start > ms) throw new Error('Timed out');
}

it('fingerprints the queue in the background, and records what\'s accepted once its fingerprints are in', async () => {
  const { Intake } = await import('../src/intake/session.js');
  await mkdir(join(drive, 'Photos')); await writeFile(join(drive, 'Photos', 'a.jpg'), 'photo');
  await mark({ path: join(drive, 'School'), choice: 'accession', at: '2026-11-01T10:00:00Z' }, { path: join(drive, 'Photos'), choice: 'unsure', at: '2026-11-02T10:00:00Z' });
  const intake = await Intake.open({ home });
  try {
    expect(intake.items.map(item => item.path)).toEqual([join(drive, 'Photos'), join(drive, 'School')]);
    await until(() => intake.items.every(item => item.phase === 'examined'));
    expect(intake.item(join(drive, 'School'))!.examined).toMatchObject({ bytes: 18, overlap: [], contains: [] });

    await intake.accept(join(drive, 'Photos'));
    await until(() => intake.item(join(drive, 'Photos'))!.phase === 'done');
    expect(intake.item(join(drive, 'Photos'))!.outcome).toMatchObject({ kind: 'accessioned', number: `${year}.001` });
    // What the catalog has on the accession is looked up for the screen: its one copy, here, and that it isn't in Porter.
    intake.catalogued(`${year}.001`);
    await until(() => !!intake.catalogued(`${year}.001`));
    expect(intake.catalogued(`${year}.001`)).toMatchObject({ preserved: 'no', copies: [{ kind: 'folder', location: join(drive, 'Photos'), behind: false, availability: 'available' }] });
    await intake.mark(join(drive, 'School'), 'ignore');
    expect(intake.summary()).toMatchObject({
      status: 'intake', waiting: 0, unrecorded: [],
      accessioned: [{ status: 'accessioned', preserved: 'no', number: `${year}.001`, name: 'Photos', path: join(drive, 'Photos'), files: 1, bytes: 5 }],
      marked: [{ path: join(drive, 'School'), choice: 'ignore' }],
    });
  } finally { await intake.close(); }
  // Accepting an unsure folder marked it accession; ignoring one marked it ignore. Both are in the log for next time.
  const queue = cli('intake').result;
  expect(queue.tasks).toEqual([]);
  expect(queue.today.accessioned).toBe(1);
});

it('sends back a folder accepted unseen when its fingerprints show it shares files, and holds one that needs a decision', async () => {
  const { Intake } = await import('../src/intake/session.js');
  cli('accession', join(drive, 'School', 'year1'));
  await mkdir(join(drive, 'Essays')); await cp(join(drive, 'School', 'year1', 'essay.txt'), join(drive, 'Essays', 'essay.txt')); await writeFile(join(drive, 'Essays', 'new.txt'), 'new');
  await mkdir(join(drive, 'Locked')); await writeFile(join(drive, 'Locked', 'a.txt'), 'secret');
  if (process.getuid?.() !== 0) await chmod(join(drive, 'Locked', 'a.txt'), 0o000);
  await mark({ path: join(drive, 'Essays'), choice: 'accession' }, { path: join(drive, 'Locked'), choice: 'accession' });
  const intake = await Intake.open({ home });
  try {
    expect(intake.clear().map(item => item.name).sort()).toEqual(['Essays', 'Locked']);
    for (const item of intake.clear()) await intake.accept(item.path);
    const essays = intake.item(join(drive, 'Essays'))!, locked = intake.item(join(drive, 'Locked'))!;
    await until(() => essays.phase === 'examined' && (process.getuid?.() === 0 || locked.phase === 'stuck'));
    expect(essays.returned).toContain(`${year}.001 year1`);
    expect(intake.clear()).toEqual([]);
    await intake.accept(essays.path);
    await until(() => essays.phase === 'done');
    expect(essays.outcome).toMatchObject({ kind: 'accessioned', number: `${year}.002` });
    if (process.getuid?.() !== 0) {
      await intake.accept(locked.path, { leaveOut: true });
      await until(() => locked.phase === 'done');
      expect((locked.outcome as unknown as { result: { leftOut: unknown[] } }).result.leftOut).toEqual([{ path: 'a.txt', reason: 'unreadable' }]);
    }
  } finally { await intake.close(); }
});

it('accessions a folder that\'s fingerprinted the moment it\'s accepted, and tells the others what they share with it', async () => {
  const { Intake } = await import('../src/intake/session.js');
  await mkdir(join(drive, 'Essays')); await cp(join(drive, 'School', 'notes.md'), join(drive, 'Essays', 'notes.md')); await writeFile(join(drive, 'Essays', 'new.txt'), 'new');
  await mark({ path: join(drive, 'School'), choice: 'accession' }, { path: join(drive, 'Essays'), choice: 'accession' });
  const intake = await Intake.open({ home });
  try {
    await until(() => intake.items.every(item => item.phase === 'examined'));
    const school = intake.item(join(drive, 'School'))!, essays = intake.item(join(drive, 'Essays'))!;
    expect(essays.examined!.overlap).toEqual([]);
    await intake.accept(school.path);
    // Recorded on the next turn from the fingerprints it has, without listing or reading it again.
    await new Promise(resolve => setImmediate(resolve));
    expect(school.phase).toBe('done');
    expect(school.outcome).toMatchObject({ kind: 'accessioned', number: `${year}.001` });
    expect(essays.examined!.overlap).toEqual([{ number: `${year}.001`, name: 'School', files: 1, bytes: 5 }]);
    expect(essays.examined!.holders.get('notes.md')).toEqual([`${year}.001`]);
    expect(intake.clear().map(item => item.name)).toEqual([]);
  } finally { await intake.close(); }
});

it('keeps back a folder accessioned with others when it shares files with one just taken in', async () => {
  const { Intake } = await import('../src/intake/session.js');
  await mkdir(join(drive, 'Essays')); await cp(join(drive, 'School', 'notes.md'), join(drive, 'Essays', 'notes.md')); await writeFile(join(drive, 'Essays', 'new.txt'), 'new');
  await mark({ path: join(drive, 'School'), choice: 'accession', at: '2026-11-02T10:00:00Z' }, { path: join(drive, 'Essays'), choice: 'accession', at: '2026-11-01T10:00:00Z' });
  const intake = await Intake.open({ home });
  try {
    await until(() => intake.items.every(item => item.phase === 'examined'));
    const clear = intake.clear();
    expect(clear.map(item => item.name)).toEqual(['School', 'Essays']);
    for (const item of clear) await intake.accept(item.path, { unseen: true });
    const school = intake.item(join(drive, 'School'))!, essays = intake.item(join(drive, 'Essays'))!;
    await until(() => school.phase === 'done' && essays.phase !== 'accepted');
    expect(essays.phase).toBe('examined');
    expect(essays.returned).toContain(`${year}.001 School`);
  } finally { await intake.close(); }
});

it('says why each thing is left out, and takes one in when its mark is cleared', async () => {
  const { Intake } = await import('../src/intake/session.js');
  const school = join(drive, 'School');
  await mark({ path: school, choice: 'accession' }, { path: join(school, 'cache'), choice: 'dispose-later' });
  const intake = await Intake.open({ home });
  try {
    const item = intake.item(school)!;
    await until(() => item.phase === 'examined');
    expect(item.listing!.leftOut).toEqual([{ path: 'cache', reason: 'dispose-later', folder: true }, { path: 'link', reason: 'link', target: 'notes.md' }]);
    expect(item.listing!.noise).toEqual([{ path: '.DS_Store', size: 6, folder: false }]);
    expect(intake.clearingTakesIn(school, join(school, 'cache'))).toBe(true);
    await intake.markInside(school, join(school, 'cache'), null);
    expect(item.phase).toBe('fingerprinting');
    await until(() => item.phase === 'examined');
    expect(item.examined!.files.map(f => f.path)).toEqual(['cache/junk.bin', 'notes.md', 'year1/essay.txt']);
    expect(item.listing!.leftOut.map(l => l.path)).toEqual(['link']);
  } finally { await intake.close(); }
});

it('builds a folder\'s tree from what it holds, what\'s left out, and what\'s weeded', async () => {
  const { Intake } = await import('../src/intake/session.js');
  const { treeOf, rowsOf } = await import('../src/intake/tree.js');
  const school = join(drive, 'School');
  await mark({ path: school, choice: 'accession' }, { path: join(school, 'cache'), choice: 'ignore' });
  const intake = await Intake.open({ home });
  try {
    const item = intake.item(school)!;
    await until(() => item.phase === 'examined');
    const tree = treeOf(item.name, item.listing!, item.examined);
    expect(tree).toMatchObject({ files: 2, bytes: 14, leftOut: 2, unread: 0 });
    expect(tree.children.map(n => [n.name, n.type, n.out?.reason ?? (n.weeded ? 'weeded' : 'in')])).toEqual([
      ['year1', 'folder', 'in'], ['notes.md', 'file', 'in'], ['cache', 'folder', 'ignore'], ['link', 'file', 'link'], ['.DS_Store', 'file', 'weeded'],
    ]);
    const year1 = tree.children[0];
    expect(year1).toMatchObject({ type: 'folder', files: 1, bytes: 9, hash: item.examined!.folders.find(f => f.path === 'year1')!.hash });
    expect(rowsOf(tree, new Set()).map(r => r.node.path)).toEqual(['', 'year1', 'notes.md', 'cache', 'link', '.DS_Store']);
    expect(rowsOf(tree, new Set(['year1'])).map(r => r.node.path)).toContain('year1/essay.txt');
  } finally { await intake.close(); }
});
