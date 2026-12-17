import { mkdir, open, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { within } from '../fs-util.js';
import type { Folder } from './walk.js';

/**
 * What a place goes on to: accession, to be taken in; unsure, to be decided in
 * intake; ignore, nothing to do; and dispose later, for a disposal still to come.
 * Unmarked is unsurveyed.
 */
export type Choice = 'accession' | 'unsure' | 'ignore' | 'dispose-later';
export const CHOICES: readonly Choice[] = ['accession', 'unsure', 'ignore', 'dispose-later'];
/** Each mark as a person says it. */
/** What each choice is called on screen. `accession` is a plan to take a place in, so it's said as one: nothing's an accession until it's in the catalog. */
export const LABEL: Record<Choice, string> = { accession: 'take in', unsure: 'unsure', ignore: 'ignore', 'dispose-later': 'dispose later' };
/** What an older survey wrote, as the marks it means now. */
const LEGACY: Record<string, Choice> = { keep: 'accession', maybe: 'unsure', toss: 'dispose-later' };
export interface Mark { choice?: Choice; note?: string; at: string }
/**
 * One line of the log, for a folder or a file at `path`. `files` means a
 * folder's own files together, as an older survey marked them. A missing
 * field is unchanged; null clears it.
 */
export interface ChoiceEvent { at: string; path: string; files?: true; choice?: Choice | null; note?: string | null }
/**
 * Where a tile's choice comes from: marked on it, a folder above it, or being
 * an accession already. `number` is the accession's.
 */
export interface Effective { choice?: Choice; source?: 'own' | 'inherited' | 'accessioned'; from?: string; number?: string }
/**
 * Where a place stands: one of the choices, which are plans, or
 * `accessioned`, which is done: it's in the catalog, or inside a folder that is.
 */
export type State = Choice | 'accessioned';
export const STATES: readonly State[] = ['accessioned', ...CHOICES];
export const stateOf = (effective: Effective): State | undefined => effective.number ? 'accessioned' : effective.choice;
/** What the catalog has on a folder that's a copy of an accession: how many copies there are, how far they've got, and whether this one is behind the rest. */
export interface Taken { number: string; copies: number; preserved: 'yes' | 'local' | 'no'; behind: boolean }

const key = (path: string, files = false) => files ? `${path}\0files` : path;

/**
 * Every mark and note, as an append-only log in the catalog: the latest line
 * for a path wins, so undo is one more line. Marks an older survey wrote as
 * keep, maybe, and toss read as accession, unsure, and dispose later.
 */
export class Choices {
  private marks = new Map<string, Mark & { path: string; files: boolean }>();
  /** Folders already accessioned, by path, with what the catalog has on each. */
  private accessioned = new Map<string, Taken>();
  private constructor(private file: string) {}

  /** No marks at all, and nowhere to keep one: for a map of something that can't be marked. */
  static none(): Choices { return new Choices(''); }

  static async load(home: string): Promise<Choices> {
    const choices = new Choices(join(home, 'regions', 'choices.jsonl'));
    let text = '';
    try { text = await readFile(choices.file, 'utf8'); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
    for (const line of text.split('\n')) {
      // A line cut short by a crash is skipped; the rest still count.
      try { if (line.trim()) choices.apply(JSON.parse(line)); } catch { /* skipped */ }
    }
    return choices;
  }

  private apply(event: ChoiceEvent) {
    if (typeof event?.path !== 'string') return;
    const k = key(event.path, !!event.files), mark = { ...this.marks.get(k), path: event.path, files: !!event.files, at: event.at };
    const choice = typeof event.choice === 'string' ? LEGACY[event.choice] ?? event.choice : event.choice;
    if (choice === null) delete mark.choice; else if (choice && CHOICES.includes(choice)) mark.choice = choice;
    if (event.note === null || event.note === '') delete mark.note; else if (typeof event.note === 'string') mark.note = event.note;
    if (mark.choice || mark.note) this.marks.set(k, mark); else this.marks.delete(k);
  }

  get(path: string, files = false): Mark | undefined { return this.marks.get(key(path, files)); }

  /** Say which folders are accessions already, so they show as taken in. */
  knowAccessions(accessioned: Map<string, Taken>): void { this.accessioned = accessioned; }
  /** The accession a folder is, if it's one. */
  accession(path: string): string | undefined { return this.accessioned.get(path)?.number; }
  /** What the catalog has on a folder that's an accession. */
  taken(path: string): Taken | undefined { return this.accessioned.get(path); }

  /** Add a line to the log, flushed to disk, then apply it. */
  async record(change: Omit<ChoiceEvent, 'at'>): Promise<void> {
    const event: ChoiceEvent = { at: new Date().toISOString(), ...change };
    await mkdir(dirname(this.file), { recursive: true });
    const handle = await open(this.file, 'a', 0o600);
    try { await handle.write(`${JSON.stringify(event)}\n`); await handle.sync(); } finally { await handle.close(); }
    this.apply(event);
  }

  /** Every mark, on any drive, by path. */
  all() { return [...this.marks.values()].sort((a, b) => a.path.localeCompare(b.path) || Number(a.files) - Number(b.files)); }

  /** The marks at or below a folder, by path. */
  under(root: string) { return [...this.marks.values()].filter(mark => within(mark.path, root)).sort((a, b) => a.path.localeCompare(b.path) || Number(a.files) - Number(b.files)); }

  /** The nearest choice made on a folder above this path, outside what was walked. */
  above(path: string): Effective {
    for (let parent = dirname(path); ; parent = dirname(parent)) {
      const choice = this.get(parent)?.choice;
      if (choice) return { choice, source: 'inherited', from: parent };
      if (dirname(parent) === parent) return {};
    }
  }

  /** A folder's choice, or its own files' together, and where it comes from. The nearest choice wins. */
  effective(folder: Folder, files = false): Effective {
    const number = files ? undefined : this.accession(folder.path);
    if (number) return { choice: 'accession', source: 'accessioned', number };
    const own = this.get(folder.path, files)?.choice;
    if (own) return { choice: own, source: 'own' };
    if (files) return this.from(this.effective(folder), folder.path);
    return folder.parent ? this.from(this.effective(folder.parent), folder.parent.path) : this.above(folder.path);
  }
  /** A file's choice: its own, or its folder's files', or its folder's. */
  effectiveFile(folder: Folder, name: string): Effective {
    const own = this.get(join(folder.path, name))?.choice;
    if (own) return { choice: own, source: 'own' };
    const files = this.effective(folder, true);
    return files.source === 'own' ? { choice: files.choice, source: 'inherited', from: folder.path } : files;
  }
  /** A choice passed down from the folder at `path`, naming the folder it was made on. */
  private from(outer: Effective, path: string): Effective {
    return outer.choice ? { choice: outer.choice, source: 'inherited', from: outer.source === 'inherited' ? outer.from : path, ...(outer.number && { number: outer.number }) } : {};
  }
}

/**
 * The folders with anything recorded on them or inside them: a choice or a
 * note. The rest are untouched, still in fog on the map.
 */
export function touched(choices: Choices, root: Folder): Set<string> {
  const paths = new Set<string>();
  for (const mark of choices.under(root.path)) {
    for (let path = mark.path; !paths.has(path); path = dirname(path)) {
      paths.add(path);
      if (path === root.path || dirname(path) === path) break;
    }
  }
  return paths;
}

/** Bytes under each state. What's accessioned isn't counted under accession, which is what's still waiting. */
export type Shares = Record<State, number>;
const none = (): Shares => ({ accessioned: 0, accession: 0, unsure: 0, ignore: 0, 'dispose-later': 0 });
/**
 * Bytes under each choice, and how much of each folder nothing covers yet.
 * `inside` has the bytes under each choice within a folder, for folders with any.
 */
export interface Tally extends Shares { total: number; unmarked: number; unmarkedIn: Map<Folder, number>; inside: Map<Folder, Shares> }
export function tally(choices: Choices, root: Folder): Tally {
  const t: Tally = { total: root.bytes, ...none(), unmarked: 0, unmarkedIn: new Map(), inside: new Map() };
  // The folders that may hold a file marked on its own: those with any mark right inside them.
  const holding = new Set(choices.under(root.path).filter(mark => !mark.files).map(mark => dirname(mark.path)));
  const visit = (folder: Folder, above?: State): Shares & { unmarked: number } => {
    const mine: State | undefined = (choices.accession(folder.path) ? 'accessioned' : undefined) ?? choices.get(folder.path)?.choice ?? above;
    const loose = choices.get(folder.path, true)?.choice ?? mine;
    const sums = { ...none(), unmarked: 0 };
    let rest = folder.ownBytes;
    if (holding.has(folder.path)) for (const [name, size] of folder.entries) {
      const own = choices.get(join(folder.path, name))?.choice;
      if (own) { sums[own] += size; rest -= size; }
    }
    if (loose) sums[loose] += rest; else sums.unmarked += rest;
    for (const child of folder.children) {
      const inner = visit(child, mine);
      for (const state of STATES) sums[state] += inner[state];
      sums.unmarked += inner.unmarked;
    }
    t.unmarkedIn.set(folder, sums.unmarked);
    if (STATES.some(state => sums[state])) t.inside.set(folder, Object.fromEntries(STATES.map(state => [state, sums[state]])) as Shares);
    return sums;
  };
  const all = visit(root, choices.above(root.path).choice);
  for (const state of STATES) t[state] = all[state];
  t.unmarked = all.unmarked;
  return t;
}
