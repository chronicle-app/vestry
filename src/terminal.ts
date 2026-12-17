import { createLogger, type Logger, type Sink } from '@chronicle.app/logging';
import packageInfo from '../package.json' with { type: 'json' };
import { COMMANDS, EVERYDAY, GLOBAL_FLAGS, MORE, type Flag } from './help.js';
import { STATES, LABEL } from './survey/choices.js';
import {
  bytes, card, clean, colorEnabled, createSink, count, date, day, definitions, glyphs, heading, hint, line, paragraph, pathArg, plural, summary, table, tilde, tildes, tokens,
  type ColorMode, type ProgressFields, type Segment, type Tokens,
} from './output/index.js';

export { colorEnabled, type ColorMode } from './output/index.js';

type Result = Record<string, any>;

/** A path as a person reads it, safe to print. */
const where = (path: unknown) => tilde(clean(path));
/** When something happened, in local time to the minute. */
const when = (iso: unknown) => iso ? date(new Date(String(iso))) : 'never';
/** A local date for a cell, like 2026-07-15, or - for none. */
const dayOf = (iso: unknown) => iso ? day(new Date(String(iso))) : '-';
/** A value as one cell, or - for none. */
const cell = (value: unknown) => clean(value) || '-';
/** Whether an accession's folder is there, in a word. */
const state = (availability: unknown) => availability === 'not-checked-offline' ? 'unchecked' : cell(availability);
/** A local date from a time in ms, or - for none. */
const dayMs = (ms: unknown) => ms === undefined || ms === null ? '-' : day(new Date(Number(ms)));
/** When a folder's files were modified, as one day or a span of them. */
const span = (oldest: string, newest: string) => oldest === '-' ? undefined : oldest === newest ? oldest : `${oldest} to ${newest}`;
/** Where an export or a bag starts in an accession's folder: `.` for the folder itself. */
const placeIn = (path: unknown) => clean(path) || '.';
/** A measure as one word, like conversations=482 or calls=12h. */
function measure(m: Result): string {
  const value = Number(m.value), hours = value / 3600;
  const shown = m.unit === 'bytes' ? bytes(value).replace(' ', '') : m.unit === 'seconds' ? (hours >= 1 ? `${Math.round(hours)}h` : `${Math.round(value / 60)}m`) : String(value);
  return `${clean(m.label ?? m.key).replaceAll(' ', '-')}=${shown}`;
}

/** How each flag is typed, the long forms lined up when any flag has a short one: `-q, --quiet`, `    --home DIR`. */
function flagTerms(flags: Flag[], t: Tokens) {
  const pad = flags.some(([name]) => name.includes(', '));
  return flags.map(([name, value, text]) => ({
    term: [[`${pad && !name.includes(', ') ? '    ' : ''}${name}`, t.command], ...(value ? [[` ${value}`, t.muted]] : [])] as Segment[],
    text,
  }));
}

export interface Failure { code: string; message: string; exitCode: number; details: Result; hint?: string }

/**
 * How vestry talks to a person: results on stdout, and everything else as
 * `@chronicle.app/logging` events, rendered on stderr by a pretty or plain sink.
 */
export class Terminal {
  /** The `--home` a person passed: added to the vestry commands in hints, so they run as printed. */
  home?: string;
  quiet = false;
  private started = Date.now();
  private output?: { sink: Sink; logger: Logger };
  private progress?: ProgressFields;

  constructor(public mode: ColorMode = 'auto') {}

  /** Take the flags that shape output, once they're parsed. */
  configure({ mode, quiet, home }: { mode: ColorMode; quiet?: boolean; home?: string }) {
    this.output?.sink.flush?.();
    this.output = undefined;
    Object.assign(this, { mode, quiet: !!quiet, home });
  }

  /**
   * Where a person's messages go: a pretty sink at a terminal, plain lines
   * otherwise. `--quiet` keeps warnings and errors.
   */
  private get log(): Logger {
    if (!this.output) {
      const sink = createSink({ pretty: !!process.stderr.isTTY, t: tokens(colorEnabled(this.mode, !!process.stderr.isTTY)), level: this.quiet ? 'warn' : 'info' });
      this.output = { sink, logger: createLogger({ scope: 'cli', sink }) };
    }
    return this.output.logger;
  }
  /** Colors for a result on stdout. */
  private get t(): Tokens { return tokens(colorEnabled(this.mode, !!process.stdout.isTTY)); }
  /** Columns a result fits: the terminal's, or unbounded when piped, so nothing is cut. */
  private get width(): number { return process.stdout.isTTY ? (process.stdout.columns || 80) - 1 : Number.POSITIVE_INFINITY; }
  private print(lines: string[]) { if (lines.length) process.stdout.write(`${lines.join('\n')}\n`); }

  /**
   * A hint's text made safe to print, since its paths and Chronicle's hints
   * come from outside, and with `--home` added to each vestry command in it,
   * so the command finds the same catalog.
   */
  private next(text: string): string {
    text = clean(text);
    if (!this.home) return text;
    return text.replaceAll(/`(vestry [^`]*)`/g, (span, command: string) => /--home|--help/.test(command) ? span : `\`${command} --home ${pathArg(this.home!)}\``);
  }
  private hint(text: string): string[] { return hint(this.next(text), this.t, this.width); }

  /** A command under way: a live line at a terminal, a heartbeat in a log. */
  start(title: string) {
    this.started = Date.now();
    this.progress = { title: clean(title).replace(/[\r\n\t]/g, ' '), elapsedMs: 0 };
    this.log.emit({ level: 'debug', kind: 'progress', message: this.progress.title, fields: { ...this.progress } });
  }
  activity(message: string, done?: string, total?: string) {
    if (!this.progress) return;
    const activity = clean(message).replace(/[\r\n\t]/g, ' ');
    this.progress = { ...this.progress, activity, done: done === undefined ? undefined : Number(done), total: total === undefined ? undefined : Number(total), elapsedMs: Date.now() - this.started };
    this.log.emit({ level: 'debug', kind: 'progress', message: activity, fields: { ...this.progress } });
  }
  /** Take the live line down and say what's held back, before the result prints. */
  stopActivity() {
    this.progress = undefined;
    this.output?.sink.flush?.();
  }
  /** Something that went wrong but didn't stop the command. */
  warn(message: string, next?: string) {
    this.log.emit({ level: 'warn', kind: 'notice', message: tildes(clean(message)), ...(next && { hint: { action: this.next(next) } }) });
  }

  help(usage: string, command?: string) {
    const t = this.t, width = Number.isFinite(this.width) ? this.width : 80;
    const usageOf = (c: string) => usage.split('\n').filter(l => l.startsWith(`  vestry ${c} `) || l === `  vestry ${c}`).map(l => l.trim());
    const section = (name: string, body: string[]) => body.length ? ['', heading(name, t, width), ...body] : [];
    const global = section('Global flags', definitions(flagTerms(GLOBAL_FLAGS, t), t, width));
    const help = command ? COMMANDS[command] : undefined;
    if (command && help) {
      this.print([
        ...paragraph(help.summary, t, width),
        ...section('Usage', usageOf(command).map(text => `  ${t.command(text)}`)),
        ...(help.details ?? []).flatMap(text => ['', ...paragraph(text, t, width, 2)]),
        ...section('Flags', definitions(flagTerms(help.flags ?? [], t), t, width)),
        ...global,
      ]);
      return;
    }
    const list = (commands: string[]) => definitions(commands.map(c => ({
      term: [[usageOf(c)[0].replace(/^vestry /, '').split(/ \[| --/)[0], t.command]] as Segment[],
      text: COMMANDS[c].summary,
    })), t, width);
    this.print([
      heading(`Vestry ${packageInfo.version}`, t, width),
      ...paragraph('Take in your files. Know where they are. Check them anytime.', t, width),
      ...section('Usage', [`  ${t.command('vestry <command> [flags]')}`]),
      ...section('Commands', list(EVERYDAY)),
      ...section('More commands', list(MORE)),
      ...global,
      '',
      ...paragraph('ACCESSION is an accession number, like 2026.001, or the path of its folder. Nothing on disk changes: the catalog keeps the account of your files.', t, width),
      '',
      ...paragraph('Add `--help` to any command to see its flags.', t, width),
    ]);
  }

  /**
   * Rows under muted headings and a rule, a word to a cell and paths last.
   * Nothing is cut, so grep and awk see every value; the terminal wraps a
   * row too long for it. The last column's rule stops at the terminal's edge.
   */
  private rows(headings: string[], cells: string[][], { numeric = [], muted = [], indent = 0 }: { numeric?: string[]; muted?: string[]; indent?: number } = {}): string[] {
    if (!cells.length) return [];
    const { lines } = table({ headings, cells, numeric: headings.map(h => numeric.includes(h)), muted: headings.map(h => muted.includes(h)) }, this.t, Number.POSITIVE_INFINITY);
    const widths = headings.map((heading, i) => Math.max(heading.length, ...cells.map(row => row[i].length)));
    const before = widths.slice(0, -1).reduce((sum, w) => sum + w + 2, indent);
    widths[widths.length - 1] = Math.max(headings.at(-1)!.length, Math.min(widths.at(-1)!, this.width - before));
    lines[1] = this.t.muted(widths.map(w => glyphs.rule.repeat(w)).join('  '));
    return lines.map(text => ' '.repeat(indent) + text);
  }

  /**
   * A row for each record type in the exports counted, one word to a cell so
   * grep and awk can read it, and a line for each export not counted.
   */
  private surveyTable(readers: Result[], t: Tokens, indent = 0): { lines: string[]; uncounted: string[] } {
    const counted = readers.filter(r => r.outcome === 'counted'), several = counted.length > 1;
    const cells = counted.flatMap(reader => Object.entries(reader.survey as Record<string, Result>).map(([kind, part]) => [
      clean(reader.source), ...(several ? [placeIn(reader.root)] : []), clean(kind), String(part.count), dayOf(part.earliest), dayOf(part.latest),
      [...(part.asOf ? [`as-of=${dayOf(part.asOf)}`] : []), ...(part.measures ?? []).map(measure)].join(' '),
    ]));
    const measured = cells.some(row => row.at(-1));
    const headings = ['source', ...(several ? ['export'] : []), 'kind', 'count', 'first', 'last', ...(measured ? ['measures'] : [])];
    const { lines, hidden } = cells.length ? table({ headings, cells: measured ? cells : cells.map(row => row.slice(0, -1)), numeric: headings.map(h => h === 'count') }, t, this.width - indent) : { lines: [], hidden: [] };
    const dropped = hidden.length ? this.hint(`The ${hidden.join(' and ')} ${plural('columns', hidden.length)} didn't fit. Widen the terminal, or use \`--json\`.`) : [];
    return { lines: [...lines.map(text => ' '.repeat(indent) + text), ...dropped], uncounted: readers.filter(r => r.outcome !== 'counted').map(r => `${clean(r.source)} in ${placeIn(r.root)}: ${clean(r.reason)}`) };
  }

  result(command: string, result: Result) {
    if (command === 'count') {
      const { lines, uncounted } = this.surveyTable(result.readers, this.t);
      this.print(lines);
      for (const note of uncounted) this.warn(note);
      if (!result.readers.length) this.warn(`Chronicle didn't recognize an export in ${clean(result.number)}`, 'Run `chronicle sources --all` to see what it reads.');
      return;
    }
    this.print(command === 'survey' ? this.surveyed(result)
      : command === 'intake' ? (result.status === 'fingerprinted' ? this.fingerprinted(result) : result.status === 'intake' ? this.intook(result) : this.waiting(result))
      : command === 'accession' ? this.accessioned(result)
      : command === 'preserve' ? this.preserved(result)
      : command === 'list' ? this.listed(result.accessions)
      : command === 'show' ? this.shown(result)
      : command === 'check' ? this.checked(result)
      : command === 'store' ? this.stored(result)
      : this.changed(command, result));
  }

  /** What a survey found: its size, how much is marked, and each choice, with notes under the table. */
  private surveyed(result: Result): string[] {
    const t = this.t, size = result.size, totals = result.bytes, marks = result.marks as Result[];
    const out = [summary({ status: 'success', title: `Surveyed ${where(result.root)}`, durationMs: Date.now() - this.started }, t, Number.POSITIVE_INFINITY)];
    out.push(...card([
      ['Size', `${bytes(size.bytes)}, ${count(size.files)} ${plural('files', size.files)}, ${count(size.folders)} ${plural('folders', size.folders)}`],
      ['Surveyed', `${result.percentSurveyed}%, ${bytes(totals.unsurveyed)} unsurveyed`],
      ...STATES.filter(state => totals[state]).map(state => [state === 'accessioned' ? 'Accessioned' : LABEL[state][0].toUpperCase() + LABEL[state].slice(1), bytes(totals[state])] as [string, string]),
      ['Walked', when(result.walkedAt)],
    ], t, this.width, 2));
    out.push(...this.section('Marks', this.rows(['mark', 'size', 'what', 'path'], marks.map(mark => [cell(mark.choice), mark.bytes === null ? '-' : bytes(mark.bytes).replace(' ', ''),
      mark.files ? 'files' : 'folder', `${where(mark.path)}${mark.files ? '/' : ''}`]), { numeric: ['size'], indent: 2 })));
    for (const mark of marks.filter(m => m.note)) out.push(line([['  '], [`${where(mark.path)}${mark.files ? '/' : ''}`, t.muted], ['  '], [clean(mark.note)]], Number.POSITIVE_INFINITY));
    if (!marks.length) out.push(...this.hint('Nothing marked yet. In the map, press 1 for take in, 2 for unsure, 3 for ignore, or 4 for dispose later.'));
    return out;
  }

  /** What's waiting for intake: a row per folder, plugged-in drives first, then notes and what to run. */
  private waiting(result: Result): string[] {
    const t = this.t, tasks = result.tasks as Result[];
    const today = result.today.accessioned || result.today.held
      ? [line([[`Today: ${count(result.today.accessioned)} accessioned, ${count(result.today.held)} already held`, t.muted]], Number.POSITIVE_INFINITY)] : [];
    if (!tasks.length) return ['Nothing waiting for intake', ...today, ...this.hint('Mark folders take in or unsure in a survey: `vestry survey DIR`')];
    const drives = new Set(tasks.map(task => task.drive)).size;
    const out = [line([['Waiting for intake', t.strong], [`  ${count(tasks.length)} ${plural('folders', tasks.length)} on ${count(drives)} ${plural('drives', drives)}`, t.muted]], this.width), ...today];
    const printed = (task: Result) => !task.available ? 'unplugged' : task.bytes ? `${Math.min(100, Math.floor(task.fingerprinted.bytes / task.bytes * 100))}%` : task.fingerprinted?.files ? 'some' : '0%';
    out.push('', ...this.rows(['mark', 'drive', 'size', 'fingerprinted', 'marked', 'path'], tasks.map(task => [
      LABEL[task.mark as keyof typeof LABEL].replaceAll(' ', '-'), cell(task.drive).replaceAll(' ', '-'), task.bytes === null ? '-' : bytes(task.bytes).replace(' ', ''), printed(task), dayOf(task.markedAt), where(task.path),
    ]), { numeric: ['size', 'fingerprinted'], muted: ['marked'] }));
    for (const task of tasks.filter(task => task.inside.length || task.note)) {
      const inside = task.inside.length ? `${count(task.inside.length)} marked inside` : '';
      out.push(line([[where(task.path), t.muted], ['  '], [[inside, task.note ? clean(task.note) : ''].filter(Boolean).join('. ')]], Number.POSITIVE_INFINITY));
    }
    const first = tasks.find(task => task.available);
    if (first) out.push(...this.hint(`To take one in: \`vestry accession ${pathArg(first.path)}\``));
    if (tasks.some(task => task.available && printed(task) !== '100%')) out.push(...this.hint('To fingerprint them first, while you do something else: `vestry intake --fingerprint`'));
    if (tasks.some(task => !task.available)) out.push(...this.hint('Plug in the other drives to fingerprint what\'s on them.'));
    return out;
  }

  /** What an intake screen did: what it took in and found held, what was marked, and what's still waiting. */
  private intook(result: Result): string[] {
    const t = this.t, taken = result.accessioned as Result[], held = result.held as Result[], marked = result.marked as Result[];
    const out = [summary({ status: 'success', title: taken.length ? `Accessioned ${count(taken.length)} ${plural('folders', taken.length)}` : 'Intake closed', durationMs: Date.now() - this.started }, t, Number.POSITIVE_INFINITY)];
    const byChoice = (choice: string) => marked.filter(m => m.choice === choice).length;
    out.push(...card(([
      ['Accessioned', taken.length ? `${count(taken.length)}, ${bytes(taken.reduce((n, a) => n + Number(a.bytes), 0))}` : undefined],
      ['Copies', result.copies?.length ? `${count(result.copies.length)} recorded as copies of accessions` : undefined],
      ['Held', held.length ? `${count(held.length)} already held by accessions` : undefined],
      ['Marked', marked.length ? [['ignore', 'ignore'], ['dispose-later', 'dispose later']].filter(([c]) => byChoice(c)).map(([c, label]) => `${count(byChoice(c))} ${label}`).join(', ') : undefined],
      ['Waiting', `${count(result.waiting)} ${plural('folders', result.waiting)}`],
    ] as [string, string | undefined][]).filter((entry): entry is [string, string] => !!entry[1]), t, this.width, 2));
    out.push(...this.section('Accessions', this.rows(['accession', 'status', 'files', 'size', 'path'], taken.map(a => [clean(a.number), cell(a.status), String(a.files), bytes(a.bytes).replace(' ', ''), where(a.path)]), { numeric: ['files', 'size'], indent: 2 })));
    out.push(...this.section('Copies', this.rows(['accession', 'path'], ((result.copies ?? []) as Result[]).map(c => [clean(c.number), where(c.path)]), { indent: 2 })));
    out.push(...this.section('Held', this.rows(['accession', 'as', 'path'], held.map(h => [clean(h.number), cell(h.within), where(h.path)]), { indent: 2 })));
    const loose = new Set([...taken, ...((result.copies ?? []) as Result[])].filter(a => a.preserved === 'no').map(a => a.number)).size;
    if (loose) out.push(...this.hint(`${count(loose)} ${loose === 1 ? 'accession isn\'t' : 'accessions aren\'t'} in Porter yet. To put ${loose === 1 ? 'it' : 'them'} there: \`vestry preserve\``));
    const unrecorded = result.unrecorded?.length ?? 0;
    if (unrecorded) out.push(...this.hint(`${count(unrecorded)} accepted ${plural('folders', unrecorded)} ${unrecorded === 1 ? 'wasn\'t recorded before intake closed. It\'s' : 'weren\'t recorded before intake closed. They\'re'} still waiting: \`vestry intake\``));
    return out;
  }

  /** What fingerprinting read: totals, a row per folder, and what couldn't be read under the table. */
  private fingerprinted(result: Result): string[] {
    const t = this.t, folders = result.folders as Result[], unread: Result[] = folders.flatMap(f => (f.unread as Result[]).map(u => ({ ...u, folder: f.path })));
    const out = [summary({ status: unread.length ? 'warning' : 'success', title: `Fingerprinted ${count(folders.length)} ${plural('folders', folders.length)}`, durationMs: Date.now() - this.started }, t, Number.POSITIVE_INFINITY)];
    out.push(...card([
      ['Files', `${count(result.files)} ${plural('files', result.files)}, ${bytes(result.bytes)}`],
      ['Read', result.read.files === result.files ? 'all of them' : `${count(result.read.files)} ${plural('files', result.read.files)}, ${bytes(result.read.bytes)}. The rest had fingerprints already`],
    ], t, this.width, 2));
    out.push(...this.section('Folders', this.rows(['files', 'size', 'read', 'unread', 'path'], folders.map(f => [
      String(f.files), bytes(f.bytes).replace(' ', ''), String(f.read.files), String(f.unread.length), where(f.path),
    ]), { numeric: ['files', 'size', 'read', 'unread'], indent: 2 })));
    for (const u of unread.slice(0, 3)) out.push(line([['  '], [glyphs.failure, t.danger], [' '], [where(`${u.folder}/${u.path}`)], [`  ${clean(u.reason)}`, t.muted]], Number.POSITIVE_INFINITY));
    if (unread.length > 3) out.push(line([['  '], [`and ${count(unread.length - 3)} more`, t.muted]], Number.POSITIVE_INFINITY));
    if (result.unplugged?.length) out.push(...this.hint(`${count(result.unplugged.length)} ${plural('folders', result.unplugged.length)} ${result.unplugged.length === 1 ? 'is' : 'are'} on drives that aren't plugged in.`));
    return out;
  }

  /** What accessioning a folder came to: a new accession, a new tip for one, or a folder that's held already. */
  private accessioned(result: Result): string[] {
    const t = this.t, width = this.width;
    const titles: Record<string, string> = { accessioned: `Accessioned as ${clean(result.number)}`, updated: `${clean(result.number)} updated`, unchanged: `${clean(result.number)} unchanged`, held: `Already held in ${clean(result.number)}`,
      copy: `Recorded as a copy of ${clean(result.number)}`, behind: `${clean(result.number)} has changed since this copy` };
    const out = [summary({ status: 'success', title: titles[result.status] ?? 'Done', durationMs: Date.now() - this.started }, t, width)];
    const span = !result.oldest ? undefined : dayOf(result.oldest) === dayOf(result.newest) ? dayOf(result.oldest) : `${dayOf(result.oldest)} to ${dayOf(result.newest)}`;
    out.push(...card(([
      ['Name', clean(result.name)],
      ['Title', result.title ? clean(result.title) : undefined],
      ...(result.status === 'held' ? [['Held by', `${clean(result.number)} ${clean(result.heldBy)}${result.within ? `, as ${clean(result.within)}` : ''}, at ${where(result.heldAt)}`]] : []),
      ...(result.status === 'copy' ? [['Copy of', `${clean(result.number)} ${clean(result.copyOf)}${result.behind ? ', as it was before it changed' : ''}`], ['Copies', `${count(result.copies)} folders`]] : []),
      ['Location', where(result.path)],
      ['Drive', clean(result.drive)],
      ['Contents', `${count(result.files)} ${plural('files', result.files)}, ${bytes(result.bytes)}`],
      ['Dates', span],
      ['Tip', clean(result.tip)],
      ['Read', result.read.files === result.files ? `${count(result.read.files)} ${plural('files', result.read.files)}` : `${count(result.read.files)} ${plural('files', result.read.files)}. ${count(result.known)} had fingerprints already`],
      ['Weeded', result.weeded?.files ? `${count(result.weeded.files)} ${plural('files', result.weeded.files)} a computer made, ${bytes(result.weeded.bytes)}` : undefined],
      ['Description', result.description ? clean(result.description) : undefined],
    ] as [string, string | undefined][]).filter((entry): entry is [string, string] => !!entry[1]), t, width, 2));
    const leftOut = result.leftOut as Result[];
    out.push(...this.section('Left out', this.rows(['reason', 'path'], leftOut.slice(0, 10).map(item => [cell(item.reason).replaceAll(' ', '-'), clean(item.path)]), { indent: 2 })));
    if (leftOut.length > 10) out.push(...this.hint(`And ${count(leftOut.length - 10)} more. Add \`--json\` to see them all.`));
    if (result.overlap?.length) out.push(...this.section('Also in', this.rows(['accession', 'files', 'size'], (result.overlap as Result[]).map(o => [clean(o.number), String(o.files), bytes(o.bytes).replace(' ', '')]), { numeric: ['files', 'size'], indent: 2 })));
    if (result.contains?.length) out.push(...this.section('Holds', this.rows(['accession', 'path'], (result.contains as Result[]).map(c => [clean(c.number), clean(c.within)]), { indent: 2 })));
    out.push(...this.bags(result.bags ?? []));
    return out;
  }

  /** The BagIt bags in an accession: a row each, with what its manifest makes of the files, and a few that aren't as it says. */
  private bags(bags: Result[]): string[] {
    const t = this.t;
    const out = this.section('BagIt bags', this.rows(['status', 'files', 'differ', 'missing', 'unlisted', 'path'], bags.map(b => [
      cell(b.status), String(b.files), String(b.mismatched), String(b.missing), String(b.unlisted), placeIn(b.path),
    ]), { numeric: ['files', 'differ', 'missing', 'unlisted'], indent: 2 }));
    const said: Record<string, string> = { mismatched: 'differs from its manifest', missing: 'isn\'t in the accession', unlisted: 'isn\'t in its manifest' };
    for (const b of bags) for (const e of (b.examples as Result[]).slice(0, 3)) {
      out.push(line([['  '], [glyphs.warning, t.warning], [' '], [`${b.path ? `${clean(b.path)}/` : ''}${clean(e.path)}`], [`  ${said[e.reason] ?? clean(e.reason)}`, t.muted]], Number.POSITIVE_INFINITY));
    }
    if (bags.some(b => b.status === 'damaged')) out.push(...this.hint('A file that differs from its bag\'s manifest was changed after the bag was made, or is damaged.'));
    if (bags.some(b => b.status === 'packed')) out.push(...this.hint('A packed bag keeps its files in data.zip, so its manifest can\'t be compared with them.'));
    return out;
  }

  /** A blank line, a title, and the lines under it; nothing when there are none. */
  private section(name: string, body: string[], after: Segment[] = []): string[] {
    return body.length ? ['', line([[name, this.t.strong], ...after], this.width), ...body] : [];
  }

  /** How far preserving got: a card for one accession, a row for each of several, and what went wrong under them. */
  private preserved(result: Result): string[] {
    const t = this.t, width = this.width, all = result.accessions as Result[], mirror = result.mirror as Result | undefined;
    if (!all.length) return ['Nothing waiting to preserve', ...this.hint('Every accession is preserved. Take in more with `vestry intake`.')];
    const bad = all.filter(a => a.problems || a.status === 'unplugged'), [one] = all, files = (n: number) => `${count(n)} ${plural('files', n)}`;
    const said: Record<string, string> = { preserved: 'preserved', local: 'in Porter, waiting on a remote', changed: 'not preserved', unplugged: 'not preserved' };
    const reached = all.filter(a => a.status === 'preserved').length, local = all.filter(a => a.status === 'local');
    const title = all.length === 1 ? `${clean(one.number)} ${said[one.status]}` : `Preserved ${count(reached)} of ${count(all.length)} accessions`;
    const out = [summary({ status: bad.length || mirror?.failed ? 'warning' : 'success', title, durationMs: Date.now() - this.started }, t, width)];
    const sum = (pick: (a: Result) => number) => all.reduce((n, a) => n + pick(a), 0);
    const fresh = sum(a => a.new.blobs), held = sum(a => a.held.files);
    out.push(...card(([
      ...(all.length === 1 ? [['Name', clean(one.name)], ['Location', where(one.path)]] : []),
      ['Files', `${files(sum(a => a.files))}, ${bytes(sum(a => a.bytes))}`],
      ['New', fresh ? `${count(fresh)} ${plural('blobs', fresh)}, ${bytes(sum(a => a.new.bytes))}` : 'nothing'],
      ['Held', held ? `${files(held)} already in Porter` : undefined],
      ['Manifest', all.length === 1 && one.manifest ? clean(one.manifest) : undefined],
      ['Porter', where(result.porter)],
      ['Remote', all.length === 1 && one.remote ? clean(one.remote) : undefined],
      ['Mirror', mirror ? `${count(mirror.uploaded)} ${plural('blobs', mirror.uploaded)} copied to ${where(mirror.path)}${mirror.failed ? `. ${count(mirror.failed)} failed` : ''}` : undefined],
    ] as [string, string | undefined][]).filter((entry): entry is [string, string] => !!entry[1]), t, width, 2));
    if (all.length > 1) out.push(...this.section('Accessions', this.rows(['accession', 'status', 'files', 'size', 'new', 'path'], all.map(a => [
      clean(a.number), cell(a.status), String(a.files), bytes(a.bytes).replace(' ', ''), String(a.new.blobs), where(a.path),
    ]), { numeric: ['files', 'size', 'new'], indent: 2 })));
    for (const a of bad) {
      const problems = (a.problems ?? []) as Result[];
      if (a.status === 'unplugged') out.push(line([['  '], [glyphs.failure, t.danger], [` ${clean(a.number)}  its folder isn't there: ${where(a.path)}`]], Number.POSITIVE_INFINITY));
      for (const p of problems.slice(0, 3)) out.push(line([['  '], [glyphs.failure, t.danger], [` ${clean(a.number)}  ${clean(p.path)}`], [`  ${clean(p.reason)}`, t.muted]], Number.POSITIVE_INFINITY));
      if (problems.length > 3) out.push(line([['  '], [`and ${count(problems.length - 3)} more in ${clean(a.number)}`, t.muted]], Number.POSITIVE_INFINITY));
    }
    const changed = bad.find(a => a.status === 'changed');
    if (changed) out.push(...this.hint(`Files changed since they were fingerprinted. Run \`vestry accession ${pathArg(changed.path)}\` to take the folder in as it is now, then preserve it again.`));
    if (bad.some(a => a.status === 'unplugged')) out.push(...this.hint('Plug in the other drives, then run this again.'));
    if (local.length && !bad.length) out.push(...this.hint(`${local.length === 1 ? 'It has' : `${count(local.length)} have`} one copy, in Porter. ${local.length === 1 ? 'It\'s' : 'They\'re'} preserved once a remote has a checked copy. Pass \`--mirror DIR\` to keep one in a folder on another drive.`));
    return out;
  }

  /** What Vestry takes up in Porter, with a row for each accession. Or one accession's part of it, and its largest files. */
  private stored(result: Result): string[] {
    const t = this.t, width = this.width, size = (n: unknown) => bytes(Number(n)).replace(' ', ''), blobs = (n: number) => `${count(n)} ${plural('blobs', n)}`;
    if (result.number) {
      const number = clean(result.number), files = (n: number) => `${count(n)} ${plural('files', n)}`;
      if (!result.blobs) return [summary({ status: 'warning', title: `${number} isn't in Porter`, durationMs: Date.now() - this.started }, t, width),
        ...card([['Name', clean(result.name)], ['Porter', where(result.porter)]], t, width, 2), ...this.hint(`To put it there: \`vestry preserve ${number}\``)];
      const out = [summary({ status: result.state === 'whole' ? 'success' : 'warning', title: `${number} takes up ${bytes(result.bytes)} in Porter`, durationMs: Date.now() - this.started }, t, width)];
      out.push(...card(([
        ['Name', clean(result.name)],
        ['Files', `${count(result.files)} of ${files(result.of.files)}, in ${blobs(result.blobs)}`],
        ['Only here', bytes(result.only)],
        ['Shared', result.shared ? `${bytes(result.shared)}, with other accessions` : undefined],
        ['Earlier', result.earlier ? `${bytes(result.earlier)}, from files it had before they changed` : undefined],
        ['Missing', result.missing.files ? `${files(result.missing.files)}, ${bytes(result.missing.bytes)}` : undefined],
        ['Porter', where(result.porter)],
      ] as [string, string | undefined][]).filter((entry): entry is [string, string] => !!entry[1]), t, width, 2));
      out.push(...this.section('Largest', this.rows(['size', 'also', 'path'], (result.largest as Result[]).map(file => [size(file.size), file.also.length ? file.also.map(clean).join(',') : '-', clean(file.path)]), { numeric: ['size'], indent: 2 })));
      if (result.missing.files) out.push(...this.hint(`With its folder plugged in, run \`vestry preserve ${number}\` to put in what's missing.`));
      return out;
    }
    // The whole store: what Vestry takes up, and a row for each accession. The map says the rest.
    const all = (result.accessions as Result[]).filter(a => a.blobs), mine = result.held.bytes + result.earlier.bytes;
    const out = [summary({ status: 'success', title: `Vestry has ${bytes(mine)} in Porter`, durationMs: Date.now() - this.started }, t, width)];
    out.push(...card(([
      ['Porter', where(result.porter)],
      ['Accessions', `${bytes(result.held.bytes)} in ${count(all.length)}`],
      ['Earlier', result.earlier.blobs ? `${bytes(result.earlier.bytes)}, from files no accession has now` : undefined],
      ['Not Vestry\'s', result.unknown.blobs ? `${bytes(result.unknown.bytes)}, ${blobs(result.unknown.blobs)}` : undefined],
    ] as [string, string | undefined][]).filter((entry): entry is [string, string] => !!entry[1]), t, width, 2));
    out.push(...this.section('Accessions', this.rows(['accession', 'size', 'files', 'name'], [...all].sort((x, y) => y.bytes - x.bytes).map(a => [
      clean(a.number), size(a.bytes), String(a.files), clean(a.name),
    ]), { numeric: ['size', 'files'], indent: 2 })));
    const [first] = all;
    if (first) out.push(...this.hint(`Run \`vestry store ${clean(first.number)}\` to see an accession's largest files.`));
    return out;
  }

  /** A row per accession: its number, whether its folder is there, and its size, with any titles under the table. */
  private accessions(accessions: Result[]): string[] {
    const out = this.rows(['accession', 'state', 'preserved', 'copies', 'drive', 'files', 'size', 'accessioned', 'path'], accessions.map(a => [
      clean(a.number), state(a.availability), a.preserved === 'yes' || a.preserved === 'local' ? a.preserved : '-', String(a.copies), cell(a.driveName).replaceAll(' ', '-'), String(a.files), bytes(a.bytes).replace(' ', ''), dayOf(a.accessionedAt), where(a.location),
    ]), { numeric: ['copies', 'files', 'size'], muted: ['accessioned'] });
    for (const a of accessions.filter(a => a.title)) out.push(line([[clean(a.number), this.t.muted], ['  '], [clean(a.title)]], Number.POSITIVE_INFINITY));
    return out;
  }


  /** Every accession, or what to do when there are none. */
  private listed(accessions: Result[]): string[] {
    if (!accessions.length) return ['No accessions yet', ...this.hint('Mark what to take in with `vestry survey DIR`, or take a folder in now with `vestry accession DIR`.')];
    return this.accessions(accessions);
  }

  /** An accession: its number and name, then where it is, what's in it, and what's been done with it. */
  private shown(a: Result): string[] {
    const t = this.t, width = this.width, check = a.lastCheck as Result | null, counted = a.lastCount as Result | null;
    const out = [line([[clean(a.number), t.strong], [`  ${clean(a.title ?? a.name)}`]], width)];
    const there: Record<string, string> = { available: '', missing: '  missing', unplugged: `  ${clean(a.driveName)} isn't plugged in` };
    const checked = !check ? 'never'
      : `${when(check.at)}, ${check.problems.length ? `${count(check.problems.length)} ${plural('files', check.problems.length)} not as fingerprinted` : 'every file as fingerprinted'}${check.tip === a.tip ? '' : ', before its last update'}`;
    out.push(...card(([
      ['Name', a.title ? clean(a.name) : undefined],
      ['Description', a.description ? clean(a.description) : undefined],
      ['Location', `${where(a.location)}${there[a.availability] ?? ''}`],
      ['Drive', clean(a.driveName)],
      ['Contents', `${count(a.files)} ${plural('files', a.files)}, ${bytes(a.bytes)}`],
      ['Dates', span(dayMs(a.oldest), dayMs(a.newest))],
      ['Accessioned', when(a.accessionedAt)],
      ['Updated', a.updatedAt !== a.accessionedAt ? when(a.updatedAt) : undefined],
      ['Tip', clean(a.tip)],
      ['Checked', checked],
      ['Counted', counted ? when(counted.at) : undefined],
      ['Preserved', a.preserved === 'yes' ? 'yes' : a.preserved === 'local' ? 'in Porter, waiting on a remote' : 'no'],
    ] as [string, string | undefined][]).filter((entry): entry is [string, string] => !!entry[1]), t, width, 2));
    out.push(...this.section('Copies', this.rows(['copy', 'state', 'checked', 'drive', 'path'], (a.copies as Result[]).map(copy => [
      cell(copy.kind), copy.availability && copy.availability !== 'available' ? cell(copy.availability) : copy.behind ? 'behind' : cell(copy.state ?? 'unchecked'), copy.verifiedAt ? dayOf(copy.verifiedAt) : '-',
      copy.kind === 'folder' ? cell(copy.driveName).replaceAll(' ', '-') : '-', copy.kind === 'remote' ? clean(copy.location) : where(copy.location),
    ]), { muted: ['checked'], indent: 2 })));
    const leftOut = a.leftOut as Result[];
    out.push(...this.section('Left out', this.rows(['reason', 'path'], leftOut.slice(0, 10).map(item => [cell(item.reason).replaceAll(' ', '-'), clean(item.path)]), { indent: 2 })));
    if (leftOut.length > 10) out.push(...this.hint(`And ${count(leftOut.length - 10)} more. Add \`--json\` to see them all.`));
    out.push(...this.bags(a.bags ?? []));
    if (counted?.readers.length) {
      const { lines, uncounted } = this.surveyTable(counted.readers, t, 2);
      out.push(...this.section('Records', [...lines, ...uncounted.map(note => line([['  '], [glyphs.warning, t.warning], [' '], [note]], Number.POSITIVE_INFINITY))], [[`  ${when(counted.at)}`, t.muted]]));
    }
    if (a.tips.length > 1) out.push(...this.section('Tips', this.rows(['date', 'tip'], (a.tips as Result[]).map(tip => [dayOf(tip.at), clean(tip.tip)]), { muted: ['date'], indent: 2 })));
    if (a.availability === 'unplugged') out.push(...this.hint(`Plug in ${clean(a.driveName)} to check it or count what's in it.`));
    if (a.availability === 'missing') out.push(...this.hint('Its folder isn\'t where it was taken in. If it moved, move it back.'));
    return out;
  }

  /** A copy's state as one word: where it stands against the catalog, or that it holds what the accession was before. */
  private copyState(copy: Result): string {
    return copy.status === 'ok' && copy.behind ? 'behind' : cell(copy.status);
  }

  /** What's wrong in each copy, a few lines apiece. */
  private copyProblems(all: Result[]): string[] {
    const t = this.t, out: string[] = [];
    for (const a of all) for (const copy of a.copies as Result[]) {
      const problems = copy.problems as Result[], place = copy.kind === 'folder' ? where(copy.location) : copy.kind === 'porter' ? 'Porter' : clean(copy.drive);
      for (const p of problems.slice(0, 3)) out.push(line([['  '], [glyphs.failure, t.danger], [` ${clean(a.number)}  ${clean(p.path)}`], [`  ${clean(p.reason)} in ${place}`, t.muted]], Number.POSITIVE_INFINITY));
      if (problems.length > 3) out.push(line([['  '], [`and ${count(problems.length - 3)} more in ${place}`, t.muted]], Number.POSITIVE_INFINITY));
    }
    return out;
  }

  /** What to do about copies that aren't as the catalog says. */
  private copyHints(all: Result[], one: boolean): string[] {
    const out: string[] = [], copies: Result[] = all.flatMap(a => (a.copies as Result[]).map(copy => ({ ...copy, number: a.number })));
    const first = (kind: string, ...statuses: string[]) => copies.find(copy => copy.kind === kind && statuses.includes(copy.status));
    const changed = first('folder', 'changed', 'damaged'), incomplete = first('porter', 'incomplete'), gone = first('porter', 'gone');
    if (changed && !one) out.push(...this.hint(`Run \`vestry check ${clean(changed.number)}\` to read its files and see what changed.`));
    if (one && copies.some(copy => copy.problems.some((p: Result) => p.reason === 'damaged') && copy.kind === 'folder')) out.push(...this.hint('A damaged file\'s bytes changed while its size and modified time stayed the same. Get it back from another copy before you take the folder in again.'));
    else if (changed && one) out.push(...this.hint(`To take the folder in as it is now: \`vestry accession ${pathArg(changed.location)}\``));
    if (first('folder', 'missing')) out.push(...this.hint('A missing folder isn\'t where it was taken in. If it moved, move it back. If it\'s gone for good, run `vestry forget PATH` on it.'));
    if (incomplete) out.push(...this.hint(`With a folder copy plugged in, run \`vestry preserve ${clean(incomplete.number)}\` to put back what's missing from Porter.`));
    if (first('porter', 'damaged')) out.push(...this.hint('Porter keeps a damaged blob as it is. Take its file out of Porter\'s `objects` folder, then preserve the accession again.'));
    if (gone) out.push(...this.hint(`Porter's folder isn't there: ${where(gone.location)}. If it moved, move it back.`));
    if (first('remote', 'unverified')) out.push(...this.hint('Porter no longer counts a checked copy on the remote. Run `vestry preserve` to send it again.'));
    if (copies.some(copy => copy.behind)) out.push(...this.hint('A copy that\'s behind holds what the accession was before its files changed somewhere else.'));
    return out;
  }

  /** The copies of the accessions checked, a row each. */
  private copyRows(all: Result[], numbered: boolean): string[] {
    return this.rows([...(numbered ? ['accession'] : []), 'copy', 'state', 'drive', 'path'], all.flatMap(a => (a.copies as Result[]).map(copy => [
      ...(numbered ? [clean(a.number)] : []), cell(copy.kind), this.copyState(copy), copy.kind === 'folder' ? cell(copy.drive).replaceAll(' ', '-') : '-', copy.kind === 'remote' ? clean(copy.location) : where(copy.location),
    ])), { indent: 2 });
  }

  /** What a check found: for one accession a card, its copies, and each file that wasn't as fingerprinted; for all of them, a row a copy. */
  private checked(result: Result): string[] {
    if (result.accessions) return this.lookedOver(result);
    const t = this.t, width = this.width, number = clean(result.number);
    const titles: Record<string, string> = {
      checked: `${number} checked`, changed: `${number} changed since it was fingerprinted`, damaged: `${number} has damaged files`,
      missing: `${number} has a missing folder`, incomplete: `${number}'s copy in Porter isn't whole`,
    };
    const out = [summary({ status: result.status === 'checked' ? 'success' : result.status === 'damaged' ? 'failure' : 'warning', title: titles[result.status] ?? 'Done', durationMs: Date.now() - this.started }, t, width)];
    const reached = (result.copies as Result[]).filter(copy => copy.status !== 'unplugged' && copy.status !== 'missing' && copy.status !== 'gone').length;
    out.push(...card([
      ['Name', clean(result.name)],
      ['Files', `${count(result.files)} ${plural('files', result.files)}, ${bytes(result.bytes)}`],
      ['Copies', `${count(result.copies.length)}, ${reached === result.copies.length ? 'all' : count(reached)} read`],
    ], t, width, 2));
    out.push(...this.section('Copies', this.copyRows([result], false)));
    out.push(...this.copyProblems([result]), ...this.copyHints([result], true));
    return out;
  }

  /** Every accession against the catalog: a line for each, and under it a row for each of its copies, saying how it stands. */
  private lookedOver(result: Result): string[] {
    const t = this.t, width = this.width, all = result.accessions as Result[];
    if (!all.length) return ['No accessions to check', ...this.hint('Take a folder in with `vestry accession DIR`.')];
    const fine = all.filter(a => a.status === 'checked').length, unchecked = all.filter(a => a.status === 'unchecked').length;
    const out = [summary({ status: result.status === 'checked' ? 'success' : result.status === 'damaged' ? 'failure' : 'warning', title: `${count(fine)} of ${count(all.length)} ${plural('accessions', all.length)} as the catalog says`, durationMs: Date.now() - this.started }, t, width)];
    // An accession is a line of its own, with its copies under it, so a copy never reads as an accession.
    const rows = this.copyRows(all, false).slice(2).map(text => `  ${text}`);
    let next = 0;
    for (const a of all) {
      const said = a.status === 'checked' ? [] : [[`  ${cell(a.status)}`, a.status === 'damaged' ? t.danger : a.status === 'unchecked' ? t.muted : t.warning] as Segment];
      out.push(line([['  '], [clean(a.number), t.strong], [`  ${clean(a.name)}`], [`  ${count(a.copies.length)} ${a.copies.length === 1 ? 'copy' : 'copies'}`, t.muted], ...said], Number.POSITIVE_INFINITY));
      out.push(...rows.slice(next, next += a.copies.length));
    }
    out.push(...this.copyProblems(all), ...this.copyHints(all, false));
    if (unchecked) out.push(...this.hint(`${count(unchecked)} ${unchecked === 1 ? 'has no copy that could be reached, so it wasn\'t' : 'have no copy that could be reached, so they weren\'t'} checked.`));
    if (result.depth === 'quick' && result.status === 'checked') out.push(...this.hint('This looked at names and sizes. Pass `--full` to read every file.'));
    return out;
  }

  /** What edit and forget did to the catalog. */
  private changed(command: string, result: Result): string[] {
    const t = this.t, width = this.width, number = clean(result.number);
    if (command === 'forget') {
      return [summary({ status: 'success', title: result.copy ? `A copy of ${number} forgotten` : `${number} forgotten`, durationMs: Date.now() - this.started }, t, width),
        ...card([['Name', clean(result.name)], ['Location', where(result.location)]], t, width, 2),
        ...this.hint(result.copy ? `Its folder hasn't changed. ${number} has ${count(result.copies)} ${result.copies === 1 ? 'folder' : 'folders'} left.` : 'Its folder hasn\'t changed. If it\'s marked accession in a survey, it\'s waiting in `vestry intake` again.')];
    }
    return [summary({ status: 'success', title: `${number} edited`, durationMs: Date.now() - this.started }, t, width),
      ...card(([['Title', result.title ? clean(result.title) : 'none'], ['Description', result.description ? clean(result.description) : 'none']] as [string, string][]), t, width, 2)];
  }

  /** What stopped the command, and what to do about it: the error's hint, or the command's help. */
  error(command: string, failure: Failure) {
    // Cancelling is a choice, not a failure: said plainly.
    if (failure.details.cancelled) return this.log.info(clean(failure.message));
    const next = failure.hint ?? (failure.exitCode === 2 ? (COMMANDS[command] ? `Run \`vestry ${command} --help\` for help.` : 'Run `vestry --help` to see the commands.') : undefined);
    this.stopActivity();
    this.log.emit({ level: 'error', kind: 'error', message: tildes(clean(failure.message)), error: { code: failure.code, exitCode: failure.exitCode },
      ...(next && { hint: { action: this.next(next) } }) });
    this.log.flush();
  }
}
