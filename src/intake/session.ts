import { lstat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { copyAvailability, preservedOf, type Availability } from '../accessions.js';
import { Catalog, type Copy } from '../catalog/db.js';
import { driveOf } from '../catalog/drives.js';
import { within } from '../fs-util.js';
import { homePath, type Context } from '../home.js';
import { Choices, type Choice, type Mark } from '../survey/choices.js';
import { compare, compareWith, examine, record, type Examined } from './accession.js';
import { OUT, type FingerprintProgress, type Listing } from './fingerprint.js';
import { intakeQueue, type Task } from './queue.js';

/**
 * Where a folder is in intake: waiting to be fingerprinted, being
 * fingerprinted, examined and waiting for a decision, accepted and waiting to
 * be fingerprinted, accepted and being fingerprinted to be recorded, stuck on
 * files that couldn't be read, done, or failed.
 */
/** What the catalog has on an accession: its copies, whether each folder is there, and how far it's got toward a remote. */
export interface Catalogued { number: string; preserved: 'yes' | 'local' | 'no'; copies: (Copy & { behind: boolean; availability?: Availability })[] }
export type Phase = 'waiting' | 'fingerprinting' | 'examined' | 'accepted' | 'recording' | 'stuck' | 'done' | 'failed';
/** How a folder left the queue: taken in, recorded as a copy, found held, or marked so intake has nothing to do. */
export type Outcome =
  | { kind: 'accessioned' | 'updated' | 'unchanged' | 'behind' | 'copy' | 'held'; number: string; result: Record<string, unknown> }
  | { kind: 'marked'; choice: Choice };

/** A folder in intake: its task, and what's happened to it since the screen opened. */
export interface Item extends Task {
  phase: Phase;
  progress?: FingerprintProgress;
  /** What's in it, as soon as it's listed, before its files are fingerprinted. */
  listing?: Listing;
  examined?: Examined;
  /** A mark inside it changed after it was examined, so it's fingerprinted again. */
  stale?: boolean;
  /** Accepted before its fingerprints were seen. If they show it shares files with an accession, it waits to be decided. */
  blind?: boolean;
  /** Why a folder accepted unseen wasn't taken in: what it shares. */
  returned?: string;
  /** Record files that couldn't be read as left out. */
  leaveOut?: boolean;
  outcome?: Outcome;
  error?: string;
  /** When it was done, for the order of what's done. */
  doneAt?: number;
}

/** How often to look for drives plugged in or taken out. */
const DRIVES_EVERY = 5000;

/**
 * Intake while its screen is open: the queue, fingerprinted in the background
 * one folder at a time. Accepted folders go first, then the one selected,
 * then the rest in order. A folder accepted once its fingerprints are in is
 * recorded then and there, from them; one accepted before is recorded as soon
 * as they are. Moving on stops a folder's fingerprinting where it is; what's
 * read is kept, so it picks up there.
 */
export class Intake {
  private current?: { item: Item; abort: AbortController };
  private worker?: Promise<void>;
  private selected?: string;
  private closed = false;
  private timer?: NodeJS.Timeout;
  private soon?: NodeJS.Timeout;
  private listeners = new Set<() => void>();
  /** Accepted folders whose fingerprints are in, to record one at a time, so the screen keeps up between them. */
  private toRecord: Item[] = [];
  private recording?: NodeJS.Immediate;
  readonly started = Date.now();
  /** Goes up each time something's recorded, so what's worked out from the catalog can be worked out again. */
  recorded = 0;
  /** What's been looked up about accessions, until the catalog or the drives change. */
  private about = new Map<string, Catalogued>();
  private asking = new Set<string>();

  private constructor(readonly items: Item[], private choices: Choices, private catalog: Catalog, private context: Context) {}

  /** Open intake on the queue, or on `tasks` if they've been read already. */
  static async open(context: Context & { within?: string } = {}, tasks?: Task[]): Promise<Intake> {
    const home = homePath(context.home);
    const queue = tasks ?? (await intakeQueue(context)).tasks;
    const intake = new Intake(queue.map(task => ({ ...task, inside: [...task.inside], phase: 'waiting' })), await Choices.load(home), Catalog.open(home), context);
    intake.timer = setInterval(() => void intake.drives(), DRIVES_EVERY);
    intake.kick();
    return intake;
  }

  /** Call `listener` when anything changes. Returns a function that stops it. */
  watch(listener: () => void): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  private changed() { clearTimeout(this.soon); this.soon = undefined; for (const listener of this.listeners) listener(); }
  /** Progress, at most a few times a second. */
  private changedSoon() { this.soon ??= setTimeout(() => this.changed(), 200); }

  item(path: string): Item | undefined { return this.items.find(item => item.path === path); }
  /** The folder being fingerprinted now. */
  get working(): Item | undefined { return this.current?.item; }
  /** Folders accepted but not recorded yet. */
  get pending(): Item[] { return this.items.filter(item => ['accepted', 'recording', 'stuck'].includes(item.phase)); }

  /** The mark made on a path in survey or here, or on a folder's own files together. */
  markAt(path: string, files = false): Mark | undefined { return this.choices.get(path, files); }
  /** Where accessions hold a file with this fingerprint. */
  holdingFile(sha256: string) { return this.catalog.holdingFile(sha256); }
  /** The accessions that hold a folder with this hash, and where in them. */
  holdingFolder(hash: string) { return this.catalog.holding(hash); }

  /**
   * What the catalog has on an accession, for a folder that's a copy of it.
   * Nothing the first time it's asked: it's looked up, and the screen is told
   * when it's in.
   */
  catalogued(number: string): Catalogued | undefined {
    const known = this.about.get(number);
    if (!known && !this.asking.has(number) && !this.closed) void this.learn(number);
    return known;
  }
  private async learn(number: string): Promise<void> {
    this.asking.add(number);
    try {
      const accession = this.catalog.accession(number), copies = this.catalog.copies(number), mounts = this.catalog.mounts();
      if (!accession) return;
      const seen = await Promise.all(copies.map(async copy => ({ ...copy, behind: copy.tip !== accession.tip, ...(copy.kind === 'folder' && { availability: await copyAvailability(copy, mounts) }) })));
      this.about.set(number, { number, preserved: preservedOf(accession, copies), copies: seen });
      if (!this.closed) this.changed();
    } finally { this.asking.delete(number); }
  }

  /** The folder the screen is on: it's fingerprinted next, unless an accepted one is waiting. */
  select(path: string): void {
    if (this.selected === path) return;
    this.selected = path;
    const item = this.item(path);
    if (item?.phase === 'waiting' && item.available) this.preempt(item);
  }

  /**
   * Take a folder in. Once its fingerprints are in, it's recorded from them
   * straight away; before, it's recorded when they are. One accepted before
   * they were seen, or `unseen` with others, waits instead if, when it's
   * recorded, it shares files with an accession, even one just taken in. A
   * folder marked unsure is marked accession.
   */
  async accept(path: string, options: { leaveOut?: boolean; unseen?: boolean } = {}): Promise<void> {
    const item = this.item(path);
    if (!item || ['done', 'accepted', 'recording'].includes(item.phase)) return;
    if (item.mark !== 'accession') { await this.choices.record({ path, choice: 'accession' }); item.mark = 'accession'; }
    const ready = !!item.examined && !item.stale && item.phase !== 'fingerprinting';
    Object.assign(item, { phase: 'accepted', blind: !!options.unseen || !item.examined, returned: undefined, error: undefined, ...(options.leaveOut && { leaveOut: true }) });
    this.changed();
    if (ready) this.recordSoon(item); else this.preempt(item);
  }

  /** Folders that need no decision: marked accession, nothing unsure inside, and nothing found that needs a look. */
  clear(): Item[] {
    return this.items.filter(item => item.available && item.mark === 'accession' && !item.inside.some(inside => inside.mark === 'unsure')
      && ['waiting', 'fingerprinting', 'examined'].includes(item.phase) && !item.returned
      && (!item.examined || !item.examined.overlap.length && !item.examined.contains.length && !item.examined.read.unread.length));
  }

  /** Mark a folder unsure, ignore, or dispose later. Ignore and dispose later take it out of intake. */
  async mark(path: string, choice: Exclude<Choice, 'accession'>): Promise<void> {
    const item = this.item(path);
    if (!item || item.phase === 'done') return;
    await this.choices.record({ path, choice });
    if (this.current?.item === item) this.current.abort.abort();
    if (choice === 'unsure') Object.assign(item, { mark: 'unsure', phase: item.examined && !item.stale ? 'examined' : 'waiting', blind: undefined });
    else Object.assign(item, { phase: 'done', outcome: { kind: 'marked', choice }, doneAt: Date.now() });
    this.changed();
  }

  /**
   * Mark something inside a folder, or clear its mark, as survey would. What
   * the folder takes in follows its marks, so it's fingerprinted again; what's
   * read is kept, so only what's new is read.
   */
  async markInside(path: string, inner: string, choice: Choice | null): Promise<void> {
    const item = this.item(path);
    if (!item || item.phase === 'done' || !within(inner, path) || inner === path) return;
    await this.choices.record({ path: inner, choice });
    item.inside = this.choices.under(path).filter(m => m.path !== path && !m.files && (m.choice === 'accession' || m.choice === 'unsure'))
      .map(m => ({ path: m.path, mark: m.choice as 'accession' | 'unsure' }));
    this.again(path);
  }

  /**
   * Whether clearing the mark on something inside a folder takes it in: so
   * long as nothing between it and the folder is marked to leave out.
   */
  clearingTakesIn(path: string, inner: string): boolean {
    for (let at = dirname(inner); at !== path && within(at, path); at = dirname(at)) if (OUT.has(this.choices.get(at)?.choice)) return false;
    return true;
  }

  /** Change the note on a folder, or on something in one. A folder's note becomes its accession's description. */
  async note(path: string, text: string | null): Promise<void> {
    await this.choices.record({ path, note: text });
    const item = this.item(path);
    if (item) { if (text) item.note = text; else delete item.note; }
    this.changed();
  }

  /** Fingerprint a folder again: after its files are fixed, or its marks changed. Only files that changed are read. */
  again(path: string): void {
    const item = this.item(path);
    if (!item || item.phase === 'done') return;
    item.stale = true;
    if (['examined', 'failed'].includes(item.phase)) item.phase = 'waiting';
    if (item.phase === 'stuck') item.phase = 'accepted';
    if (this.current?.item === item) this.current.abort.abort();
    this.toRecord = this.toRecord.filter(other => other !== item);
    Object.assign(item, { error: undefined });
    this.changed();
    this.preempt(item);
  }

  /** What intake did while it was open, for the summary once it closes. */
  summary(): Record<string, unknown> {
    const done = this.items.filter(item => item.outcome).sort((a, b) => (a.doneAt ?? 0) - (b.doneAt ?? 0));
    const taken = done.flatMap(item => item.outcome!.kind === 'marked' ? [] : [{ item, outcome: item.outcome as Extract<Outcome, { number: string }> }]);
    return {
      status: 'intake',
      accessioned: taken.filter(t => t.outcome.kind !== 'held' && t.outcome.kind !== 'copy').map(t => ({ status: t.outcome.kind, preserved: t.outcome.result.preserved, number: t.outcome.number, name: t.item.name, path: t.item.path, files: t.outcome.result.files, bytes: t.outcome.result.bytes })),
      copies: taken.filter(t => t.outcome.kind === 'copy').map(t => ({ number: t.outcome.number, preserved: t.outcome.result.preserved, path: t.item.path })),
      held: taken.filter(t => t.outcome.kind === 'held').map(t => ({ number: t.outcome.number, within: t.outcome.result.within, path: t.item.path })),
      marked: done.flatMap(item => item.outcome!.kind === 'marked' ? [{ path: item.path, choice: item.outcome!.choice }] : []),
      waiting: this.items.filter(item => !item.outcome).length,
      unrecorded: this.pending.map(item => item.path),
    };
  }

  /** Stop fingerprinting, record what's accepted and fingerprinted already, and close the catalog. What's read so far is kept. */
  async close(): Promise<void> {
    this.closed = true;
    clearInterval(this.timer); clearTimeout(this.soon); clearImmediate(this.recording);
    for (const item of this.toRecord.splice(0)) if (item.phase === 'accepted') this.finish(item);
    this.current?.abort.abort();
    await this.worker;
    this.catalog.close();
  }

  /** Record an accepted folder on the next turn, after the screen has shown it's accepted. */
  private recordSoon(item: Item) {
    this.toRecord.push(item);
    const next = () => {
      this.recording = undefined;
      const one = this.toRecord.shift();
      if (one?.phase === 'accepted') { this.finish(one); this.changed(); }
      if (this.toRecord.length) this.recording = setImmediate(next);
    };
    this.recording ??= setImmediate(next);
  }

  /** Stop what's being fingerprinted for a folder that should go first. An accepted folder isn't stopped. */
  private preempt(item: Item) {
    const current = this.current?.item;
    if (current && current !== item && !['accepted', 'recording'].includes(current.phase)) this.current!.abort.abort();
    this.kick();
  }
  private kick() { if (!this.closed) this.worker ??= this.work().finally(() => { this.worker = undefined; if (!this.closed && this.next()) this.kick(); }); }

  /** What to work on next: an accepted folder, then the selected one, then the next in order. */
  private next(): Item | undefined {
    const live = this.items.filter(item => item.available && !this.toRecord.includes(item));
    return live.find(item => item.phase === 'accepted')
      ?? live.find(item => item.path === this.selected && item.phase === 'waiting')
      ?? live.find(item => item.phase === 'waiting');
  }

  private async work(): Promise<void> {
    for (let item = this.next(); item && !this.closed; item = this.next()) {
      const abort = new AbortController();
      this.current = { item, abort };
      item.phase = item.phase === 'accepted' ? 'recording' : 'fingerprinting';
      item.stale = false;
      this.changed();
      try {
        const drive = await driveOf(item.path);
        const examined = await examine(item.path, drive, this.choices, this.catalog, {
          signal: abort.signal,
          onListing: listing => { item!.listing = listing; this.changedSoon(); },
          onFingerprint: p => { item!.progress = p; this.changedSoon(); },
        });
        // A mark inside changed while it was read: what it read may be wrong, so it goes round again.
        if (item.stale) throw abort.signal.reason ?? new Error('stale');
        item.examined = examined;
        item.listing = examined.listing;
        // It may have been accepted or marked while it was read; then that stands.
        const phase = item.phase as Phase;
        if (phase === 'recording' || phase === 'accepted') this.finish(item);
        else if (phase === 'fingerprinting') item.phase = 'examined';
      } catch (error) {
        // Stopped to make way for another folder, or because it was marked: it goes back to where it was.
        if (abort.signal.aborted || item.stale) {
          if (item.phase === 'recording') item.phase = 'accepted';
          else if (item.phase === 'fingerprinting') item.phase = item.examined && !item.stale ? 'examined' : 'waiting';
        } else Object.assign(item, { phase: 'failed', error: (error as Error).message });
      } finally {
        item.progress = undefined;
        this.current = undefined;
        this.changed();
      }
    }
  }

  /** Record an accepted folder whose fingerprints are in, or say why it can't be yet. */
  private finish(item: Item) {
    const examined = item.examined!;
    if (examined.read.unread.length && !item.leaveOut) { item.phase = 'stuck'; return; }
    if (item.blind && !examined.existing && !examined.held && (examined.overlap.length || examined.contains.length)) {
      const [first] = examined.overlap, [whole] = examined.contains, total = examined.files.length;
      Object.assign(item, {
        phase: 'examined', blind: false,
        returned: first ? `${first.files === total ? `All ${total === 1 ? 'its file is' : 'its files are'}` : `${first.files} of its ${total} files ${first.files === 1 ? 'is' : 'are'}`} in ${first.number} ${first.name}.`
          : `It holds ${whole.number} whole, as ${whole.within}.`,
      });
      return;
    }
    let result: Record<string, unknown>;
    try { result = record(examined, this.catalog, this.choices, { leaveOut: item.leaveOut }); }
    catch (error) { Object.assign(item, { phase: 'failed', error: (error as Error).message }); return; }
    const kind = result.status as Extract<Outcome, { number: string }>['kind'], number = String(result.number);
    // How far the accession has got, kept now: the catalog is closed by the time the summary is made.
    const now = this.catalog.accession(number);
    if (now) result.preserved = preservedOf(now, this.catalog.copies(number));
    this.about.delete(number);
    Object.assign(item, { phase: 'done', outcome: { kind, number, result }, doneAt: Date.now() });
    this.recorded++;
    // The catalog changed: what the others share with it, or whether it holds them, may have too.
    if (kind !== 'accessioned' && kind !== 'updated') return;
    for (const other of this.items) {
      if (other === item || !other.examined || other.phase === 'done') continue;
      Object.assign(other.examined, kind === 'accessioned' ? compareWith(other.examined, examined, { number, name: String(result.name) }) : compare(other.examined, this.catalog));
    }
  }

  /** Notice drives plugged in or taken out, so their folders can be fingerprinted, or stop being. */
  private async drives(): Promise<void> {
    let changed = false;
    for (const item of this.items.filter(item => item.phase !== 'done')) {
      const there = !!(await lstat(item.path).catch(() => undefined))?.isDirectory();
      if (there === item.available) continue;
      changed = true;
      item.available = there;
      if (there) item.drive = (await driveOf(item.path).catch(() => undefined))?.name ?? item.drive;
      else if (this.current?.item === item) this.current.abort.abort();
    }
    if (changed) { this.about.clear(); this.changed(); this.kick(); }
  }
}
