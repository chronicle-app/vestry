import { createHash } from 'node:crypto';
import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { chronicleVersion, scanExports, surveyPath, type KindSurvey, type SurveyRow } from '../chronicle.js';
import { diagnostic } from '../errors.js';
import { atomicJson, within } from '../fs-util.js';
import { bytes, clean, count, duration, screen } from '../output/index.js';

const { clip, command, fit, ink, note, section } = screen;
import type { Guess } from './guess.js';
import { itemPath, type Item } from './layout.js';
import type { Line } from './preview.js';
import { findFolder, type Walk } from './walk.js';

/** An export Chronicle recognizes, and the source that reads it. One root can have several. */
export interface Found { root: string; source: string; strategy: string; status: string; label?: string }
/** Where Chronicle is in finding exports below the surveyed folder. */
export type Scan = { state: 'starting' | 'scanning' } | { state: 'done'; found: Found[] } | { state: 'unavailable' | 'failed'; reason: string; hint?: string };
/** What counting an export's records came to: each source that reads it, and what it counted. */
export type Count = { state: 'waiting' } | { state: 'counting'; since: number } | { state: 'counted'; at: string; readers: SurveyRow[] } | { state: 'failed'; reason: string };

/** Counts run at most this many at a time. One export can take minutes, so a second can start beside it. */
const AT_ONCE = 2;
/** A folder holding at most this many exports has them all counted when it's selected. */
const COUNT_INSIDE = 3;
const strip = (path: string) => path.replace(/\/+$/, '');
const hash = (root: string) => createHash('sha256').update(root).digest('hex').slice(0, 32);

/**
 * Chronicle's view of a surveyed folder: the exports it recognizes, found
 * once in the background, and what each holds, counted when it's selected.
 * Both are kept in the catalog, so a second survey shows them at once. A
 * count is kept for as long as the export's files are the size and age the
 * walk saw, and Chronicle is the same version. Nothing in the folder is written.
 */
export class Exports {
  scan: Scan = { state: 'starting' };
  private counts = new Map<string, Count>();
  private saved = new Map<string, { fingerprint: string; at: string; readers: SurveyRow[] }>();
  private queue: string[] = [];
  private running = 0;
  private stop = new AbortController();
  private chronicle?: string;

  constructor(private home: string, private walk: Walk, private changed: () => void) {}

  private get scanFile() { return join(this.home, 'regions', 'walks', `${hash(this.walk.root.path)}.exports.json`); }
  private get countFile() { return join(this.home, 'regions', 'counts.jsonl'); }

  /** Find the exports below the surveyed folder, or load the ones found for this walk. */
  async start(): Promise<void> {
    try {
      this.chronicle = await chronicleVersion(this.stop.signal);
      await this.loadCounts();
      const kept = await this.loadScan();
      if (kept) { this.scan = { state: 'done', found: kept }; return this.changed(); }
      this.scan = { state: 'scanning' }; this.changed();
      const rows = await scanExports(this.walk.root.path, this.stop.signal);
      const found = rows.filter(row => row.root).map(row => ({ root: strip(row.root!), source: row.source, strategy: row.strategy, status: row.status, ...(row.label && { label: row.label }) }));
      this.scan = { state: 'done', found };
      await mkdir(dirname(this.scanFile), { recursive: true });
      await atomicJson(this.scanFile, { chronicle: this.chronicle, walkedAt: this.walk.walkedAt, found });
    } catch (error) {
      if (this.stop.signal.aborted) return;
      const failure = diagnostic(error);
      this.scan = { state: failure.code === 'CHRONICLE_UNAVAILABLE' ? 'unavailable' : 'failed', reason: failure.message, ...(failure.hint && { hint: failure.hint }) };
    }
    this.changed();
  }
  /** Stop whatever Chronicle is doing. */
  close() { this.stop.abort(); }

  private async loadScan(): Promise<Found[] | undefined> {
    try {
      const kept = JSON.parse(await readFile(this.scanFile, 'utf8'));
      return kept.chronicle === this.chronicle && kept.walkedAt === this.walk.walkedAt && Array.isArray(kept.found) ? kept.found : undefined;
    } catch { return undefined; }
  }
  private async loadCounts() {
    let text = '';
    try { text = await readFile(this.countFile, 'utf8'); } catch { return; }
    for (const line of text.split('\n')) {
      // A line cut short by a crash is skipped; the rest still count.
      try {
        const kept = line.trim() && JSON.parse(line);
        if (kept && kept.chronicle === this.chronicle && typeof kept.root === 'string') this.saved.set(kept.root, kept);
      } catch { /* skipped */ }
    }
  }

  /** How an export's files looked in the walk: their size, count, and newest change. Its count holds while this does. */
  private fingerprint(root: string): string {
    const target = /^(.*?\.zip)(?=\/|$)/i.exec(root)?.[1] ?? root;
    const folder = findFolder(this.walk.root, target);
    if (folder?.path === target) return `${folder.bytes}:${folder.files}:${folder.newest ?? ''}`;
    const parent = findFolder(this.walk.root, dirname(target)), entry = parent?.entries.find(([name]) => join(parent.path, name) === target);
    return entry ? `${entry[1]}:${entry[2]}` : '';
  }

  /** The exports a path is, or is in, and the ones inside it: below a folder, or for its loose files, the files right in it. */
  at(path: string, looseOnly = false): { own: Found[]; inside: Found[] } {
    if (this.scan.state !== 'done') return { own: [], inside: [] };
    const found = this.scan.found;
    return {
      own: found.filter(f => within(path, f.root)),
      inside: found.filter(f => f.root !== path && within(f.root, path) && (!looseOnly || dirname(f.root) === path)),
    };
  }
  /** A source's name as the guess for a folder or file that is an export. */
  guess(item: Item): Guess | undefined {
    if (this.scan.state !== 'done' || item.type === 'files') return undefined;
    const path = itemPath(item), sources = [...new Set(this.scan.found.filter(f => f.root === path).map(f => f.source))];
    return sources.length ? { label: sources.join(', '), confidence: 1 } : undefined;
  }

  count(root: string): Count | undefined {
    const known = this.counts.get(root);
    if (known) return known;
    const kept = this.saved.get(root);
    return kept && kept.fingerprint === this.fingerprint(root) ? { state: 'counted', at: kept.at, readers: kept.readers } : undefined;
  }
  get busy() { return this.running > 0; }

  /**
   * Count what the selected node's exports hold: the one it is or is in, and
   * the ones inside it when there are only a few. Counts already done or
   * running are left be. Ones waiting for an earlier selection give way.
   */
  select(path: string, looseOnly = false) {
    const { own, inside } = this.at(path, looseOnly);
    const roots = [...new Set([...own, ...(new Set(inside.map(f => f.root)).size <= COUNT_INSIDE ? inside : [])].map(f => f.root))];
    for (const root of this.queue) if (!roots.includes(root)) this.counts.delete(root);
    this.queue = roots.filter(root => !this.count(root) || this.counts.get(root)?.state === 'waiting');
    for (const root of this.queue) this.counts.set(root, { state: 'waiting' });
    this.pump();
    this.changed();
  }
  private pump() {
    while (this.running < AT_ONCE && this.queue.length) {
      const root = this.queue.shift()!;
      this.running++;
      this.counts.set(root, { state: 'counting', since: Date.now() });
      surveyPath(root, this.stop.signal).then(async rows => {
        // Chronicle counts what it finds at the path; keep the rows for this export.
        const mine = rows.filter(row => row.root && strip(row.root) === root), readers = mine.length ? mine : rows;
        const at = new Date().toISOString(), fingerprint = this.fingerprint(root);
        this.counts.set(root, { state: 'counted', at, readers });
        await mkdir(dirname(this.countFile), { recursive: true });
        await appendFile(this.countFile, `${JSON.stringify({ root, fingerprint, chronicle: this.chronicle, at, readers })}\n`);
      }, error => {
        if (this.stop.signal.aborted) return;
        const failure = diagnostic(error);
        this.counts.set(root, { state: 'failed', reason: [failure.message, failure.hint].filter(Boolean).join('. ') });
      }).catch(() => { /* a count that can't be kept still shows */ }).finally(() => {
        this.running--;
        if (!this.stop.signal.aborted) { this.changed(); this.pump(); }
      });
    }
  }
}

const month = (iso?: string) => iso?.slice(0, 7);
/** When a kind's records are from, as months or years, whichever fits. */
function range(kind: KindSurvey, room: number): string {
  const [from, to] = [month(kind.earliest), month(kind.latest)];
  if (!from || !to) return '';
  const months = from === to ? from : `${from} to ${to}`, years = from.slice(0, 4) === to.slice(0, 4) ? from.slice(0, 4) : `${from.slice(0, 4)} to ${to.slice(0, 4)}`;
  return months.length <= room ? months : years.length <= room ? years : '';
}
const measured = (value: number, unit?: 'bytes' | 'seconds') => unit === 'bytes' ? bytes(value) : unit === 'seconds' ? duration(value * 1000) : count(value);

/** What one count came to, a line per record type, most first: its name muted, then how many and when from. */
function counted(result: Count | undefined, width: number, many: boolean): Line[] {
  const out: Line[] = [], say = (text: string) => out.push(...note(text, width));
  if (!result) return out;
  if (result.state === 'waiting') { say('Waiting to count'); return out; }
  if (result.state === 'counting') { say(`Counting…  ${duration(Date.now() - result.since)}`); return out; }
  if (result.state === 'failed') { say(clean(result.reason)); return out; }
  // Readers that counted something, each under its name when there's more than one. The rest say why, once.
  const answered = result.readers.filter(reader => (!reader.status || reader.status === 'ready') && !reader.error && Object.keys(reader.survey ?? {}).length);
  if (!answered.length) {
    const reader = result.readers.find(r => r.error || r.status && r.status !== 'ready');
    say(!reader ? 'Chronicle can\'t count what it holds.' : reader.error ? clean(reader.error) : `Chronicle can't read it yet (${clean(reader.status ?? '')}).`);
    return out;
  }
  for (const reader of answered) {
    if (many && answered.length > 1) out.push([{ text: fit(clean(reader.source), width), fg: ink.text }]);
    const kinds = Object.entries(reader.survey ?? {}).sort((a, b) => b[1].count - a[1].count);
    const names = kinds.map(([key, kind]) => clean(kind.label ?? key)), numbers = kinds.map(([, kind]) => count(kind.count));
    const name = Math.min(20, Math.max(...names.map(n => n.length))), number = Math.max(...numbers.map(n => n.length));
    kinds.forEach(([, kind], i) => {
      const start = `${fit(names[i], name).padEnd(name)}  ${numbers[i].padStart(number)}`, when = range(kind, width - start.length - 2);
      out.push([{ text: `${fit(names[i], name).padEnd(name)}  `, fg: ink.muted }, { text: numbers[i].padStart(number), fg: ink.text }, ...(when ? [{ text: `  ${when}`, fg: ink.muted }] : [])]);
      for (const m of kind.measures ?? []) out.push([{ text: `${' '.repeat(name)}  ` }, { text: fit(`${measured(m.value, m.unit)} ${clean(m.label)}`, width - name - 2), fg: ink.muted }]);
    });
  }
  return out;
}

/** The source that reads an export, as its name, then how it reads it and where the export is, muted. */
function sources(found: Found[], where: string, width: number): Line {
  const names = [...new Set(found.map(f => clean(f.source)))].join(', '), strategies = [...new Set(found.map(f => clean(f.strategy)))].join(', ');
  return clip([{ text: names, fg: ink.text }, { text: `  ${strategies}${where ? `  ${where}` : ''}`, fg: ink.muted }], width);
}
const byRoot = (found: Found[]) => { const out = new Map<string, Found[]>(); for (const f of found) out.set(f.root, [...out.get(f.root) ?? [], f]); return out; };

/**
 * What Chronicle says about a selected node. `lines` are its sections: the
 * records of the export it is or is in, and the exports inside it, ending
 * with a note that Chronicle found them. When there's nothing to say there
 * are none. `foot` is a note for the bottom of the details: that Chronicle
 * isn't installed, is still looking, or couldn't.
 */
export function exportLines(exports: Exports, item: Item, width: number): { lines: Line[]; foot: Line[] } {
  const lines: Line[] = [], scan = exports.scan, none = { lines, foot: [] };
  if (item.type === 'folder' && (item.folder.kind === 'mount' || item.folder.kind === 'unreadable')) return none;
  if (scan.state === 'unavailable') return { lines, foot: [...note('Install Chronicle to see what exports here hold:', width), command('npm install -g @chronicle.app/cli', width)] };
  if (scan.state === 'failed') return { lines, foot: note(`Chronicle couldn't look for exports. ${clean(scan.reason)}${scan.hint ? ` ${clean(scan.hint)}` : ''}`, width) };
  if (scan.state !== 'done') return { lines, foot: note('Chronicle is looking for exports…', width) };
  const path = itemPath(item), { own, inside } = exports.at(path, item.type === 'files');
  if (!own.length && !inside.length) return none;
  let counts = 0;
  // What the export it is, or is in, holds.
  for (const [root, found] of byRoot(own)) {
    const result = exports.count(root);
    if (result?.state === 'counted') counts++;
    lines.push([], section('Records', width), sources(found, root === path ? '' : `in ${clean(relative(dirname(root), root))}`, width), ...counted(result, width, found.length > 1));
  }
  // The exports below it, the first few with what they hold.
  const groups = byRoot(inside);
  if (groups.size) {
    lines.push([], section('Exports inside', width, count(groups.size)));
    let shown = 0;
    for (const [root, found] of groups) {
      if (shown++ >= 6) break;
      const result = exports.count(root);
      if (result?.state === 'counted') counts++;
      lines.push(sources(found, clean(relative(path, root)), width), ...counted(result, width, found.length > 1).map(line => [{ text: '  ' }, ...clip(line, width - 2)]));
    }
    if (groups.size > 6) lines.push(...note(`+${count(groups.size - 6)} more`, width));
  }
  lines.push(...note(counts ? 'Found and counted by Chronicle.' : 'Found by Chronicle.', width, ink.faint));
  return { lines, foot: [] };
}
