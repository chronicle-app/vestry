import { afterEach, beforeEach, expect, it } from 'vitest';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { canonical } from '../src/fs-util.js';

// A stand-in for the chronicle command: it logs each call and answers as
// Chronicle's JSON does, finding one export it reads, one it can't, and one
// above the folder, which Vestry must not keep. FAKE_CHRONICLE_ROWS is what
// scan finds instead, FAKE_CHRONICLE_FAIL names a command that fails, and
// FAKE_CHRONICLE_OLD answers as a Chronicle from before scan and survey.
const fake = `#!/usr/bin/env node
const { appendFileSync, existsSync } = require('node:fs');
const { dirname } = require('node:path');
const args = process.argv.slice(2), value = flag => args[args.indexOf(flag) + 1];
appendFileSync(process.env.FAKE_CHRONICLE_LOG, JSON.stringify(args) + '\\n');
if (args[0] === '--version') console.log('@chronicle.app/cli/9.9.9 test');
else if (process.env.FAKE_CHRONICLE_OLD) {
  console.error(JSON.stringify({ level: 'error', message: 'Unknown command', error: { code: 'unknown-command', exitCode: 2 }, hint: { action: 'Run \`chronicle --help\` to see the commands.' } }));
  process.exit(2);
} else if (process.env.FAKE_CHRONICLE_FAIL === args[0] || args[0] === 'survey' && !existsSync(value('--input').split('/data.zip/')[0])) {
  console.error(JSON.stringify({ level: 'error', message: 'Nothing at ' + (value('--input') ?? args[1]), hint: { action: 'Run \`chronicle survey notes --help\` to see what it reads.' } }));
  process.exit(2);
} else if (args[0] === 'scan' && process.env.FAKE_CHRONICLE_ROWS) console.log(process.env.FAKE_CHRONICLE_ROWS);
else if (args[0] === 'scan' && args[1].endsWith('notes.zip')) console.log(JSON.stringify([
  { source: 'notes', strategy: 'archive', plugin: 'notes', status: 'ready', installed: true, root: args[1], config: { input: args[1] } },
]));
else if (args[0] === 'scan') console.log(JSON.stringify([
  { source: 'notes', strategy: 'archive', plugin: 'notes', status: 'ready', installed: true, pluginVersion: '1.2.3', root: args[1] + '/export', config: { input: args[1] + '/export', account: 'me' }, evidence: { files: ['notes.json'] } },
  { source: 'old-notes', strategy: 'archive', plugin: 'old-notes', status: 'unsupported', installed: true, root: args[1] + '/old', config: { input: args[1] + '/old' } },
  { source: 'elsewhere', strategy: 'archive', plugin: 'elsewhere', status: 'ready', installed: true, root: dirname(dirname(args[1])), config: {} },
]));
else console.log(JSON.stringify([{ source: args[1], strategy: value('--strategy'), status: 'ready', pluginVersion: '1.2.3',
  survey: { notes: { count: 3, earliest: '2019-05-01T00:00:00.000Z', latest: '2023-02-01T00:00:00.000Z', measures: [{ key: 'folders', label: 'folders', value: 2 }] } } }]));
`;

let root: string, source: string, bin: string, log: string, home: string;
beforeEach(async () => {
  root = await canonical(await mkdtemp(join(tmpdir(), 'vestry-count-')));
  source = join(root, 'source'); bin = join(root, 'bin'); log = join(root, 'chronicle.log'); home = join(root, 'records');
  await mkdir(join(source, 'export'), { recursive: true }); await mkdir(join(source, 'old')); await mkdir(bin);
  await writeFile(join(source, 'export', 'notes.json'), '[]'); await writeFile(join(source, 'old', 'notes.xml'), '<notes/>');
  await writeFile(join(bin, 'chronicle'), fake); await chmod(join(bin, 'chronicle'), 0o755); await writeFile(log, '');
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });
const run = (args: string[], env: Record<string, string> = {}) => spawnSync(process.execPath, ['bin/vestry.js', ...args, '--home', home],
  { encoding: 'utf8', env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}`, FAKE_CHRONICLE_LOG: log, TZ: 'UTC', ...env } });
const cli = (args: string[], env: Record<string, string> = {}) => {
  const child = run([...args, '--json'], env);
  return { ...child, result: JSON.parse(child.stdout) };
};
const calls = async () => (await readFile(log, 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as string[]);

it('counts each export Chronicle finds in an accession, and keeps its readers until its files change', async () => {
  const { number, tip } = cli(['accession', source]).result;
  const first = cli(['count', number]);
  expect(first.status, first.stdout).toBe(0);
  expect(first.result).toMatchObject({ command: 'count', number, tip, path: source, chronicle: '9.9.9', foundReaders: true, exitCode: 0 });
  // The export Chronicle finds above the folder isn't in it, so it isn't kept.
  expect(first.result.readers).toEqual([
    { source: 'notes', strategy: 'archive', root: 'export', pluginVersion: '1.2.3', outcome: 'counted', survey: expect.objectContaining({ notes: expect.objectContaining({ count: 3 }) }) },
    { source: 'old-notes', strategy: 'archive', root: 'old', outcome: 'skipped', reason: expect.stringContaining('can\'t read it yet') },
  ]);
  expect((await calls()).find(args => args[0] === 'survey')).toEqual(expect.arrayContaining(['notes', '--strategy', 'archive', '--input', join(source, 'export'), '--account', 'me']));
  expect((await calls()).find(args => args[0] === 'scan')![1]).toBe(source);

  const again = cli(['count', source]);
  expect(again.result.foundReaders).toBe(false);
  expect((await calls()).filter(args => args[0] === 'scan')).toHaveLength(1);
  expect(cli(['show', number]).result.lastCount).toMatchObject({ at: again.result.endedAt, readers: [{ outcome: 'counted' }, { outcome: 'skipped' }] });
  expect(cli(['count', number, '--find']).result.foundReaders).toBe(true);

  await writeFile(join(source, 'export', 'more.json'), '[1]');
  expect(cli(['accession', source]).result.status).toBe('updated');
  expect(cli(['count', number]).result.foundReaders).toBe(true);
  expect((await calls()).filter(args => args[0] === 'scan')).toHaveLength(3);
});

it('says when Chronicle is missing, and records what it couldn\'t count', async () => {
  const { number } = cli(['accession', source]).result;
  const missing = spawnSync(process.execPath, ['bin/vestry.js', 'count', number, '--home', home, '--json'], { encoding: 'utf8', env: { ...process.env, PATH: join(root, 'empty') } });
  expect(missing.status).toBe(4);
  expect(JSON.parse(missing.stdout).error).toMatchObject({ code: 'CHRONICLE_UNAVAILABLE', hint: expect.stringContaining('npm install -g @chronicle.app/cli') });
  const old = cli(['count', number], { FAKE_CHRONICLE_OLD: '1' });
  expect(old.status).toBe(4);
  expect(old.result.error).toMatchObject({ code: 'CHRONICLE_OUTDATED', hint: expect.stringContaining('npm install -g @chronicle.app/cli') });
  const failing = cli(['count', number], { FAKE_CHRONICLE_FAIL: 'survey' });
  expect(failing.status).toBe(1);
  expect(failing.result.readers[0]).toMatchObject({ source: 'notes', outcome: 'failed', reason: expect.stringMatching(/^Nothing at .*chronicle survey notes --help/) });
  expect(cli(['show', number]).result.lastCount.readers[0]).toMatchObject({ outcome: 'failed' });

  // A folder that isn't an accession says how to take it in.
  const other = join(root, 'other'); await mkdir(other);
  const refused = cli(['count', other]);
  expect(refused.status).toBe(4);
  expect(refused.result.error).toMatchObject({ code: 'REFERENCE_UNAVAILABLE', hint: expect.stringContaining('`vestry accession') });
});
