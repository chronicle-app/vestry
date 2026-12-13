import { afterEach, beforeEach, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cidOf } from '../src/preserve.js';
import { canonical } from '../src/fs-util.js';

// Porter isn't released, so these run only where it's linked into node_modules or VESTRY_PORTER names a built checkout.
const porterAt = process.env.VESTRY_PORTER ? join(process.env.VESTRY_PORTER, 'dist/src/index.js') : 'node_modules/@chronicle.app/porter/dist/src/index.js';
const withPorter = it.skipIf(!existsSync(porterAt));

let root: string, home: string, drive: string, porter: string;
beforeEach(async () => {
  root = await canonical(await mkdtemp(join(tmpdir(), 'vestry-preserve-')));
  home = join(root, 'home'); drive = join(root, 'drive'); porter = join(root, 'porter');
  await mkdir(join(drive, 'School', 'year1'), { recursive: true });
  await writeFile(join(drive, 'School', 'year1', 'essay.txt'), 'essay one');
  await writeFile(join(drive, 'School', 'notes.md'), 'notes');
  await writeFile(join(drive, 'School', 'notes copy.md'), 'notes');
});
afterEach(() => rm(root, { recursive: true, force: true }));

const run = (...args: string[]) => spawnSync(process.execPath, ['bin/vestry.js', ...args, '--home', home], { encoding: 'utf8', env: { ...process.env, TZ: 'UTC' } });
const cli = (...args: string[]) => { const child = run(...args, '--json'); return { ...child, result: JSON.parse(child.stdout) }; };
const preserve = (...args: string[]) => cli('preserve', ...args, '--porter', porter);
const year = new Date().getFullYear();
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
/** The blobs in a store's folder, by CID, with where each is. */
async function blobs(store: string): Promise<Map<string, string>> {
  const entries = await readdir(join(store, 'objects'), { withFileTypes: true, recursive: true });
  return new Map(entries.filter(e => e.isFile()).map(e => [e.name, join(e.parentPath, e.name)]));
}

withPorter('puts an accession\'s files in Porter under their fingerprints, once, with a list of them, and calls it local', async () => {
  cli('accession', join(drive, 'School'));
  const first = preserve(`${year}.001`);
  expect(first.status, first.stdout + first.stderr).toBe(0);
  expect(first.result).toMatchObject({ command: 'preserve', status: 'local', porter, exitCode: 0 });
  const [a] = first.result.accessions;
  expect(a).toMatchObject({ number: `${year}.001`, status: 'local', files: 3, bytes: 19, new: { blobs: 2, bytes: 14 }, held: { files: 1, bytes: 5 } });

  const stored = await blobs(porter);
  expect([...stored.keys()].sort()).toEqual([cidOf(sha256('essay one')), cidOf(sha256('notes')), a.manifest].sort());
  expect(await readFile(stored.get(cidOf(sha256('notes')))!, 'utf8')).toBe('notes');
  const manifest = JSON.parse(await readFile(stored.get(a.manifest)!, 'utf8'));
  expect(manifest).toMatchObject({ format: 'vestry-tip-v1', tip: a.tip });
  expect(manifest.files).toContainEqual({ path: 'year1/essay.txt', size: 9, sha256: sha256('essay one') });

  expect(cli('list').result.accessions).toMatchObject([{ number: `${year}.001`, preserved: 'local' }]);
  expect(preserve(`${year}.001`).result.accessions).toMatchObject([{ status: 'local', new: { blobs: 0 }, manifest: a.manifest }]);
  expect(preserve().result.accessions).toMatchObject([{ status: 'local', new: { blobs: 0 } }]);
});

withPorter('stops at a file that changed since it was fingerprinted, and puts in only what\'s new once it\'s accessioned again', async () => {
  cli('accession', join(drive, 'School'));
  await writeFile(join(drive, 'School', 'year1', 'essay.txt'), 'essay two');
  const stopped = preserve(`${year}.001`);
  expect(stopped.status).toBe(3);
  expect(stopped.result.error).toMatchObject({ code: 'FILES_CHANGED', problems: [{ path: 'year1/essay.txt', reason: 'changed' }] });
  expect(stopped.result.error.hint).toContain('vestry accession');
  expect(cli('list').result.accessions).toMatchObject([{ preserved: 'no' }]);
  expect([...(await blobs(porter)).keys()]).toEqual([cidOf(sha256('notes'))]);

  cli('accession', join(drive, 'School'));
  expect(preserve(`${year}.001`).result.accessions).toMatchObject([{ status: 'local', new: { blobs: 1, bytes: 9 }, held: { files: 2 } }]);
});

withPorter('takes every accession waiting, and one whose files Porter has without its folder', async () => {
  await mkdir(join(drive, 'Copy')); await writeFile(join(drive, 'Copy', 'n.md'), 'notes'); await writeFile(join(drive, 'Copy', 'e.txt'), 'essay one');
  await mkdir(join(drive, 'Other')); await writeFile(join(drive, 'Other', 'new.txt'), 'something else');
  for (const name of ['School', 'Copy', 'Other']) cli('accession', join(drive, name));
  expect(preserve(`${year}.001`).status).toBe(0);
  await rm(join(drive, 'Copy'), { recursive: true }); await rm(join(drive, 'Other'), { recursive: true });

  const rest = preserve();
  expect(rest.status).toBe(1);
  expect(rest.result.accessions).toMatchObject([
    { number: `${year}.001`, status: 'local' },
    { number: `${year}.002`, status: 'local', new: { blobs: 0 }, held: { files: 2 } },
    { number: `${year}.003`, status: 'unplugged' },
  ]);
  const one = preserve(`${year}.003`);
  expect(one.status).toBe(4);
  expect(one.result.error.code).toBe('RESOURCE_UNAVAILABLE');
  expect(preserve('1999.001').status).toBe(2);
});

withPorter('preserves an accession once a mirror has its blobs, and reads Porter back to find a damaged one', async () => {
  cli('accession', join(drive, 'School'));
  const mirror = join(root, 'mirror');
  const sent = preserve(`${year}.001`, '--mirror', mirror);
  expect(sent.result).toMatchObject({ status: 'preserved', mirror: { path: mirror, uploaded: 3, failed: 0 }, accessions: [{ status: 'preserved', remote: 'mirror' }] });
  expect(cli('list').result.accessions).toMatchObject([{ preserved: 'yes' }]);
  expect(preserve().result.accessions).toEqual([]);
  expect([...(await blobs(mirror)).keys()].sort()).toEqual([...(await blobs(porter)).keys()].sort());

  await rm(join(drive, 'School'), { recursive: true });
  const whole = cli('check', `${year}.001`);
  // The folder's gone from a drive that's there, which is worth an exit code, but Porter's copy is still read.
  expect(whole.status, whole.stdout + whole.stderr).toBe(1);
  expect(whole.result).toMatchObject({ status: 'missing', files: 3, copies: [
    { kind: 'folder', status: 'missing' }, { kind: 'porter', status: 'ok', location: porter, problems: [] }, { kind: 'remote', status: 'ok', location: 'mirror' },
  ] });
  await writeFile((await blobs(porter)).get(cidOf(sha256('essay one')))!, 'essay ???');
  const damaged = cli('check', `${year}.001`);
  expect(damaged.status).toBe(3);
  expect(damaged.result.copies[1]).toMatchObject({ kind: 'porter', status: 'damaged', problems: [{ path: 'year1/essay.txt', reason: 'damaged' }] });
  expect(cli('show', `${year}.001`).result.copies[1]).toMatchObject({ kind: 'porter', state: 'damaged', depth: 'full' });
});

withPorter('looks over every copy of every accession, in folders, in Porter, and on the remote, without reading the files', async () => {
  await mkdir(join(drive, 'Other')); await writeFile(join(drive, 'Other', 'new.txt'), 'something else');
  await mkdir(join(drive, 'Loose')); await writeFile(join(drive, 'Loose', 'a.txt'), 'aaaa');
  for (const name of ['School', 'Other', 'Loose']) cli('accession', join(drive, name));
  preserve(`${year}.001`, '--mirror', join(root, 'mirror'));
  preserve(`${year}.002`);

  const fine = cli('check');
  expect(fine.status, fine.stdout + fine.stderr).toBe(0);
  expect(fine.result).toMatchObject({ command: 'check', status: 'checked', depth: 'quick', exitCode: 0, accessions: [
    { number: `${year}.001`, status: 'checked', copies: [{ kind: 'folder', status: 'ok' }, { kind: 'porter', status: 'ok' }, { kind: 'remote', status: 'ok', location: 'mirror' }] },
    { number: `${year}.002`, status: 'checked', copies: [{ kind: 'folder', status: 'ok' }, { kind: 'porter', status: 'ok' }] },
    { number: `${year}.003`, status: 'checked', copies: [{ kind: 'folder', status: 'ok' }] },
  ] });
  expect(cli('show', `${year}.002`).result.copies).toMatchObject([{ kind: 'folder', state: 'ok', depth: 'quick' }, { kind: 'porter', state: 'ok', depth: 'quick' }]);
  expect(cli('check', '--full').result).toMatchObject({ status: 'checked', depth: 'full', accessions: [{ status: 'checked' }, { status: 'checked' }, { status: 'checked' }] });

  // A blob taken out of Porter, a file that grew, and a folder that's gone.
  await rm((await blobs(porter)).get(cidOf(sha256('notes')))!);
  await writeFile(join(drive, 'Other', 'new.txt'), 'something else again');
  await rm(join(drive, 'Loose'), { recursive: true });
  const off = cli('check');
  expect(off.status).toBe(1);
  expect(off.result.accessions).toMatchObject([
    { status: 'incomplete', copies: [{ status: 'ok' }, { status: 'incomplete', problems: [{ path: 'notes copy.md', reason: 'missing' }, { path: 'notes.md', reason: 'missing' }] }, { status: 'ok' }] },
    { status: 'changed', copies: [{ status: 'changed', problems: [{ path: 'new.txt', reason: 'changed' }] }, { status: 'ok' }] },
    { status: 'missing', copies: [{ status: 'missing' }] },
  ]);

  // Same size, other bytes: only reading finds it.
  await writeFile((await blobs(porter)).get(cidOf(sha256('essay one')))!, 'essay ???');
  expect(cli('check').result.accessions[0].copies[1].problems).toHaveLength(2);
  const read = cli('check', '--full');
  expect(read.status).toBe(3);
  expect(read.result.accessions[0]).toMatchObject({ status: 'damaged', copies: [{ status: 'ok' }, { status: 'damaged' }, { status: 'ok' }] });

  // A store that's gone isn't made again.
  await rm(porter, { recursive: true });
  expect(cli('check').result.accessions).toMatchObject([{ copies: [{}, { status: 'gone' }, { status: 'unverified' }] }, { copies: [{}, { status: 'gone' }] }, { copies: [{}] }]);
  expect(existsSync(porter)).toBe(false);
  const child = run('check', '--color', 'never');
  expect(child.stdout + child.stderr).not.toMatch(/\x1b\[/);
});

withPorter('prints what preserving did without escape codes when color is off', async () => {
  cli('accession', join(drive, 'School'));
  const child = run('preserve', '--porter', porter, '--color', 'never');
  expect(child.status, child.stderr).toBe(0);
  expect(child.stdout + child.stderr).not.toMatch(/\x1b\[/);
});

it('spells a fingerprint as a DASL CID', () => {
  expect(cidOf(sha256(''))).toBe('bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku');
});

withPorter('says what each accession takes up in Porter, what\'s shared, what\'s from earlier files, and what the catalog doesn\'t know', async () => {
  await mkdir(join(drive, 'Other'));
  await writeFile(join(drive, 'Other', 'same.md'), 'notes');
  await writeFile(join(drive, 'Other', 'own.txt'), 'only in other');
  cli('accession', join(drive, 'School')); cli('accession', join(drive, 'Other'));
  expect(run('store', '--porter', porter, '--json').status).toBe(4);
  expect(preserve().status).toBe(0);
  // A blob nothing in the catalog names, put there the way another program would.
  const { Porter } = await import(join(process.cwd(), porterAt));
  const other = await Porter.open({ root: porter });
  const stray = await other.local.put(Buffer.from('from somewhere else'));
  other.close();

  const all = cli('store', '--porter', porter);
  expect(all.status, all.stdout + all.stderr).toBe(0);
  // essay one (9), notes (5), only in other (13), a file list each, and the stray (19).
  expect(all.result).toMatchObject({ command: 'store', status: 'measured', porter, blobs: 6, shared: { blobs: 1, bytes: 5 }, earlier: { blobs: 0 }, unknown: { blobs: 1, bytes: 19 }, notWhole: 0 });
  expect(all.result.held.blobs).toBe(5);
  expect(all.result.held.bytes + all.result.unknown.bytes).toBe(all.result.bytes);
  const [school, second] = all.result.accessions;
  expect(school).toMatchObject({ number: `${year}.001`, state: 'whole', files: 3, blobs: 3, shared: 5, missing: { files: 0 } });
  expect(school.only).toBe(school.bytes - 5);
  expect(second).toMatchObject({ number: `${year}.002`, state: 'whole', files: 2, blobs: 3, shared: 5 });
  expect(all.result.largest).toContainEqual({ cid: stray.cid, size: 19, held: 'unknown', names: 0 });
  expect(all.result.largest).toContainEqual({ cid: cidOf(sha256('notes')), size: 5, held: 'shared', number: `${year}.001`, path: 'notes copy.md', names: 3 });

  const one = cli('store', `${year}.001`, '--porter', porter);
  expect(one.result).toMatchObject({ number: `${year}.001`, state: 'whole', files: 3, blobs: 3, of: { files: 3, bytes: 19 } });
  expect(one.result.largest).toEqual([
    { path: 'year1/essay.txt', size: 9, cid: cidOf(sha256('essay one')), also: [] },
    { path: 'notes copy.md', size: 5, cid: cidOf(sha256('notes')), also: [`${year}.002`] },
    { path: 'notes.md', size: 5, cid: cidOf(sha256('notes')), also: [`${year}.002`] },
  ]);

  // The essay changes: its old blob stays, held by nothing now.
  await writeFile(join(drive, 'School', 'year1', 'essay.txt'), 'essay two!');
  cli('accession', join(drive, 'School'));
  const after = cli('store', '--porter', porter).result;
  expect(after.accessions[0]).toMatchObject({ number: `${year}.001`, state: 'partial', files: 2, missing: { files: 1, bytes: 10 } });
  expect(after.notWhole).toBe(1);
  // The old essay and the old file list.
  expect(after.earlier.blobs).toBe(2);
  expect(after.largest).toContainEqual({ cid: cidOf(sha256('essay one')), size: 9, held: 'earlier', number: `${year}.001`, path: 'year1/essay.txt', names: 1 });
  expect(run('store', '--porter', porter).stdout).not.toMatch(/\x1b/);
});
