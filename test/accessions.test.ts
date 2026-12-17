import { afterEach, beforeEach, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, rename, rm, utimes, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canonical } from '../src/fs-util.js';

let root: string, home: string, folder: string;
beforeEach(async () => {
  root = await canonical(await mkdtemp(join(tmpdir(), 'arca-accessions-')));
  home = join(root, 'home'); folder = join(root, 'drive', 'Letters');
  await mkdir(join(folder, '1999'), { recursive: true });
  await writeFile(join(folder, '1999', 'march.txt'), 'Dear all, march');
  await writeFile(join(folder, 'notes.md'), 'notes');
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

const run = (...args: string[]) => spawnSync(process.execPath, ['bin/arca.js', ...args, '--home', home], { encoding: 'utf8', env: { ...process.env, TZ: 'UTC' } });
const cli = (...args: string[]) => { const child = run(...args, '--json'); return { ...child, result: JSON.parse(child.stdout) }; };
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
/** A bag made by hand, as another tool would: a declaration, a payload, and a SHA-256 manifest of it. */
async function bag(at: string, payload: Record<string, string>, manifest: Record<string, string> = Object.fromEntries(Object.entries(payload).map(([path, text]) => [path, sha256(text)]))) {
  await mkdir(join(at, 'data'), { recursive: true });
  await writeFile(join(at, 'bagit.txt'), 'BagIt-Version: 1.0\nTag-File-Character-Encoding: UTF-8\n');
  for (const [path, text] of Object.entries(payload)) await writeFile(join(at, 'data', path), text);
  await writeFile(join(at, 'manifest-sha256.txt'), Object.entries(manifest).map(([path, hash]) => `${hash}  data/${path}\n`).join(''));
}

it('shows an accession by number or path, and edits its title and description', async () => {
  const taken = cli('accession', folder).result;
  const shown = cli('show', taken.number);
  expect(shown.status, shown.stdout).toBe(0);
  expect(shown.result).toMatchObject({ number: taken.number, name: 'Letters', location: folder, files: 2, availability: 'available', tips: [{ tip: taken.tip }], bags: [], lastCheck: null, preserved: 'no' });
  expect(cli('show', folder).result.number).toBe(taken.number);
  expect(cli('show', `${taken.number.split('.')[0]}.1`).result.number).toBe(taken.number);

  expect(cli('edit', taken.number, '--title', 'Family letters', '--description', 'From the attic').result).toMatchObject({ status: 'edited', title: 'Family letters', description: 'From the attic' });
  expect(cli('edit', taken.number, '--title', '').result).not.toHaveProperty('title');
  expect(cli('edit', taken.number).result.error).toMatchObject({ code: 'INVALID_ARGUMENT' });

  const unknown = cli('show', '2001.009');
  expect(unknown.status).toBe(4);
  expect(unknown.result.error).toMatchObject({ code: 'REFERENCE_UNAVAILABLE', hint: expect.stringContaining('`arca list`') });
});

it('forgets an accession without changing its folder, and never gives its number out again', async () => {
  const first = cli('accession', folder).result;
  await mkdir(join(root, 'drive', 'Other')); await writeFile(join(root, 'drive', 'Other', 'a.txt'), 'other');
  const second = cli('accession', join(root, 'drive', 'Other')).result;
  expect(cli('forget', second.number).result).toMatchObject({ status: 'forgotten', number: second.number });
  expect(cli('list').result.accessions.map((a: { number: string }) => a.number)).toEqual([first.number]);
  expect(await lstat(join(root, 'drive', 'Other', 'a.txt'))).toBeTruthy();
  const again = cli('accession', join(root, 'drive', 'Other')).result;
  expect(again.status).toBe('accessioned');
  expect(again.number).not.toBe(second.number);
});

it('checks every file again, telling a damaged file from one that changed', async () => {
  const { number } = cli('accession', folder).result;
  const clean = cli('check', number);
  expect(clean.status, clean.stdout).toBe(0);
  expect(clean.result).toMatchObject({ status: 'checked', files: 2, read: { files: 2 }, problems: [], exitCode: 0 });

  // Other bytes of the same size, with the modified time put back: nothing wrote it on purpose.
  const march = join(folder, '1999', 'march.txt'), before = await lstat(march);
  await writeFile(march, 'Dear all, MARCH'); await utimes(march, before.atime, before.mtime);
  const damaged = cli('check', folder);
  expect(damaged.status).toBe(3);
  expect(damaged.result).toMatchObject({ status: 'damaged', problems: [{ path: '1999/march.txt', reason: 'damaged' }], exitCode: 3 });
  expect(cli('show', number).result.lastCheck).toMatchObject({ problems: [{ path: '1999/march.txt', reason: 'damaged' }] });
  // What check read is now the file's fingerprint, so taking the folder in again sees the new bytes.
  expect(cli('accession', folder).result).toMatchObject({ status: 'updated', read: { files: 0 } });

  await writeFile(join(folder, 'notes.md'), 'notes, longer');
  await rm(march);
  const changed = cli('check', number);
  expect(changed.status).toBe(1);
  expect(changed.result.problems).toEqual([{ path: '1999/march.txt', reason: 'missing' }, { path: 'notes.md', reason: 'changed' }]);

  await rename(folder, `${folder} moved`);
  const gone = cli('check', number);
  expect(gone.status).toBe(4);
  expect(gone.result.error).toMatchObject({ code: 'REFERENCE_UNAVAILABLE' });
  expect(cli('show', number).result.availability).toBe('missing');
});

it('takes in a BagIt bag like any other folder, and compares its manifest with the fingerprints', async () => {
  await bag(join(folder, 'complete'), { 'a.txt': 'apple', 'b.txt': 'banana' });
  await bag(join(folder, 'damaged'), { 'a.txt': 'apple', 'b.txt': 'banana' }, { 'a.txt': sha256('apple'), 'b.txt': sha256('bananas') });
  await bag(join(folder, 'incomplete'), { 'a.txt': 'apple', 'extra.txt': 'extra' }, { 'a.txt': sha256('apple'), 'gone.txt': sha256('gone') });
  await mkdir(join(folder, 'packed'));
  await writeFile(join(folder, 'packed', 'bagit.txt'), 'BagIt-Version: 1.0\n'); await writeFile(join(folder, 'packed', 'data.zip'), 'not really a zip');
  await writeFile(join(folder, 'packed', 'manifest-sha256.txt'), `${sha256('apple')}  data/a.txt\n`);
  const taken = cli('accession', folder);
  expect(taken.status, taken.stdout).toBe(0);
  // Every file in a bag is taken in, its declaration and manifest too: 2 letters, 4 in each of three bags, and 3 in the packed one.
  expect(taken.result.files).toBe(17);
  expect(taken.result.bags).toEqual([
    expect.objectContaining({ path: 'complete', status: 'complete', files: 2, matched: 2 }),
    expect.objectContaining({ path: 'damaged', status: 'damaged', matched: 1, mismatched: 1, examples: [{ path: 'data/b.txt', reason: 'mismatched' }] }),
    expect.objectContaining({ path: 'incomplete', status: 'incomplete', matched: 1, missing: 1, unlisted: 1 }),
    expect.objectContaining({ path: 'packed', status: 'packed', missing: 0 }),
  ]);
  expect(cli('show', taken.result.number).result.bags.map((b: { status: string }) => b.status)).toEqual(['complete', 'damaged', 'incomplete', 'packed']);

  // A bag is surveyed like any folder, and isn't taken to be an accession.
  const surveyed = cli('survey', join(folder, 'complete'));
  expect(surveyed.status, surveyed.stdout).toBe(0);
  const bagged = cli('accession', join(folder, 'complete')).result;
  expect(bagged).toMatchObject({ status: 'held', bags: [expect.objectContaining({ path: '', status: 'complete' })] });
});

it('prints show, check, edit, and forget without escape codes when color is off', () => {
  const { number } = cli('accession', folder).result;
  for (const args of [['show', number], ['check', number], ['edit', number, '--title', 'Letters'], ['list'], ['forget', number]]) {
    const child = run(...args, '--color', 'never');
    expect(child.status, child.stderr).toBe(0);
    expect(child.stdout + child.stderr).not.toContain('\x1b');
  }
});

it('brings a catalog from when an accession was one folder to one with copies', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const tip = 'vestry-folder-v1:sha256:aa', old = 'vestry-folder-v1:sha256:bb', store = join(root, 'porter'), at = '2026-01-02T03:04:05.000Z';
  await mkdir(home, { recursive: true });
  const db = new DatabaseSync(join(home, 'arca-catalog.sqlite'));
  db.exec(`
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL); INSERT INTO meta VALUES ('schemaVersion', '1');
    CREATE TABLE drives (id TEXT PRIMARY KEY, name TEXT NOT NULL, mount TEXT NOT NULL, kind TEXT NOT NULL, seen_at TEXT NOT NULL);
    INSERT INTO drives VALUES ('uuid:NAS', 'NAS', '/Volumes/NAS', 'local', '${at}');
    CREATE TABLE tips (tip TEXT PRIMARY KEY, files INTEGER NOT NULL, bytes INTEGER NOT NULL, at TEXT NOT NULL);
    INSERT INTO tips VALUES ('${tip}', 1, 5, '${at}'), ('${old}', 1, 4, '${at}');
    CREATE TABLE accessions (
      number TEXT PRIMARY KEY, tip TEXT NOT NULL REFERENCES tips (tip),
      drive TEXT NOT NULL, drive_name TEXT NOT NULL, path TEXT NOT NULL, location TEXT NOT NULL,
      name TEXT NOT NULL, title TEXT, description TEXT,
      files INTEGER NOT NULL, bytes INTEGER NOT NULL, oldest INTEGER, newest INTEGER,
      accessioned_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE (drive, path)
    );
    INSERT INTO accessions VALUES ('2026.001', '${tip}', 'uuid:MAC', 'Macintosh HD', 'Users/me/Letters', '/Users/me/Letters', 'Letters', 'My letters', NULL, 1, 5, NULL, NULL, '${at}', '${at}');
    CREATE TABLE accession_tips (number TEXT NOT NULL REFERENCES accessions (number), tip TEXT NOT NULL REFERENCES tips (tip), at TEXT NOT NULL, PRIMARY KEY (number, tip));
    INSERT INTO accession_tips VALUES ('2026.001', '${old}', '${at}'), ('2026.001', '${tip}', '${at}');
    CREATE TABLE held (drive TEXT NOT NULL, path TEXT NOT NULL, location TEXT NOT NULL, hash TEXT NOT NULL, number TEXT NOT NULL REFERENCES accessions (number), within TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (drive, path));
    INSERT INTO held VALUES ('uuid:NAS', 'Letters', '/Volumes/NAS/Letters', '${tip}', '2026.001', '', '${at}'), ('uuid:NAS', 'part', '/Volumes/NAS/part', 'x', '2026.001', 'part', '${at}');
    CREATE TABLE deposits (tip TEXT NOT NULL REFERENCES tips (tip), store TEXT NOT NULL, manifest TEXT NOT NULL, files INTEGER NOT NULL, bytes INTEGER NOT NULL, at TEXT NOT NULL, PRIMARY KEY (tip, store));
    INSERT INTO deposits VALUES ('${tip}', '${store}', 'bafymanifest', 1, 5, '${at}');
    CREATE TABLE preserved (tip TEXT NOT NULL REFERENCES tips (tip), store TEXT NOT NULL, remote TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (tip, store));
    INSERT INTO preserved VALUES ('${tip}', '${store}', 'mirror', '${at}');
  `);
  db.close();

  expect(cli('list').result.accessions).toMatchObject([{ number: '2026.001', title: 'My letters', location: '/Users/me/Letters', driveName: 'Macintosh HD', copies: 4, preserved: 'yes' }]);
  expect(cli('show', '2026.001').result.copies).toMatchObject([
    { kind: 'folder', location: '/Users/me/Letters', tip, behind: false },
    { kind: 'folder', location: '/Volumes/NAS/Letters', driveName: 'NAS', tip },
    { kind: 'porter', location: store, manifest: 'bafymanifest', tip },
    { kind: 'remote', drive: store, location: 'mirror', tip },
  ]);
  // Opened again, it's left as it is.
  expect(cli('list').result.accessions).toHaveLength(1);
});

it('moves the catalog from the Vestry folder to the Arca one the first time it runs, and only then', async () => {
  // A home of its own, so the catalog's default folder is inside the test's.
  const user = join(root, 'user'), data = process.platform === 'darwin' ? join(user, 'Library/Application Support') : join(user, 'share');
  const [from, to] = process.platform === 'darwin' ? [join(data, 'Vestry'), join(data, 'Arca')] : [join(data, 'vestry'), join(data, 'arca')];
  const taken = cli('accession', folder).result;
  await mkdir(data, { recursive: true });
  await rename(home, from);
  await rename(join(from, 'arca-catalog.sqlite'), join(from, 'vestry-catalog.sqlite'));

  const env = { ...process.env, TZ: 'UTC', HOME: user, XDG_DATA_HOME: join(user, 'share') };
  const list = () => spawnSync(process.execPath, ['bin/arca.js', 'list', '--events'], { encoding: 'utf8', env }).stdout.trim().split('\n').map(line => JSON.parse(line));
  const first = list();
  expect(first.find(event => event.phase === 'moved')).toMatchObject({ type: 'progress', from, to });
  expect(first.at(-1).result.accessions).toMatchObject([{ number: taken.number }]);
  expect(await lstat(from).catch(() => undefined)).toBeUndefined();
  expect((await lstat(join(to, 'arca-catalog.sqlite'))).isFile()).toBe(true);
  expect(await lstat(join(to, 'vestry-catalog.sqlite')).catch(() => undefined)).toBeUndefined();

  const again = list();
  expect(again.find(event => event.phase === 'moved')).toBeUndefined();
  expect(again.at(-1).result.accessions).toMatchObject([{ number: taken.number }]);
});
