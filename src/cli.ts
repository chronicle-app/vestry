import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { canonical } from './fs-util.js';
import { homePath, moveVestryHome, type Context } from './home.js';
import { ArcaError, diagnostic, usage } from './errors.js';
import { Terminal, type ColorMode } from './terminal.js';
import { editAccession, forgetAccession, showAccession } from './accessions.js';
import { check } from './check.js';
import { countAccession } from './count.js';
import { openSurvey, surveyResult } from './survey/index.js';
import { accessionFolder, fingerprintFolders, listAccessions } from './intake/accession.js';
import { intakeQueue } from './intake/queue.js';

const help = `arca — take in your files, check them, and preserve them

Usage:
  arca survey DIR [--refresh]
  arca intake [DIR] [--fingerprint]
  arca accession DIR [--title TEXT] [--description TEXT] [--leave-out]
  arca list
  arca show ACCESSION
  arca edit ACCESSION [--title TEXT] [--description TEXT]
  arca check [ACCESSION] [--full]
  arca count ACCESSION [--find]
  arca preserve [ACCESSION] [--porter DIR] [--mirror DIR]
  arca store [ACCESSION] [--porter DIR]
  arca forget ACCESSION

Options:
  --home DIR       Optional Arca records directory (default: platform app-data folder)
  --json           One versioned result on stdout
  --events         Versioned NDJSON progress and final result (excludes --json)
  --color MODE     auto, always, never (default: auto; respects NO_COLOR)
  --no-color       Disable terminal colors
  --quiet, -q      Suppress routine progress
  --help, -h       Show help

survey maps a folder's sizes and lets you mark each place take in, unsure,
ignore, or dispose later. Marks and notes are kept in Arca records; nothing on disk changes.
intake lists the folders marked take in or unsure in every survey. accession
fingerprints a folder's files and records them in the catalog under an accession number.
A BagIt bag is taken in like any other folder, and its manifest is compared with the fingerprints.
list, show, edit, and forget work on the catalog. check reads an accession's files again,
in each of its copies. With no accession, it looks over every copy of every one.
count counts the records in an accession's exports, using the chronicle command.
preserve puts an accession's files in Porter, Chronicle's blob store, to copy on to a remote.
store shows what's taking up space in Porter, as a map.
An accession can have many copies: folders on different drives, Porter, a remote.
ACCESSION is an accession number, like 2026.001, or the path of one of its folders.
`;

const allowed: Record<string, string[]> = {
  survey: ['refresh'], intake: ['fingerprint'], accession: ['title', 'description', 'leave-out'],
  list: [], show: [], edit: ['title', 'description'], check: ['full'], count: ['find'], forget: [],
  preserve: ['porter', 'mirror'], store: ['porter'],
};
const common = ['home', 'json', 'events', 'quiet', 'help', 'color', 'no-color'];
/** What each command takes, for the error when it gets the wrong number. */
const takes: Record<string, string> = { survey: 'folder', intake: 'folder', accession: 'folder' };
/** Commands that take at most one, and those that take none. */
const optional = ['intake', 'check', 'preserve', 'store'], none = ['list'];
/** Commands whose result says how they ended, as an exit code. */
const exiting = ['check', 'count', 'preserve'];

/** The command a mistyped one most likely meant, if one is close. */
function closest(typed: string): string | undefined {
  const distance = (a: string, b: string) => {
    let row = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (const [i, x] of [...a].entries()) row = row.reduce((next, _, j) => [...next, j === 0 ? i + 1 : Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (x === b[j - 1] ? 0 : 1))], [] as number[]);
    return row[b.length];
  };
  if (typed.length < 3) return undefined;
  return Object.keys(allowed).map(name => [name, distance(typed, name)] as const).filter(([, d]) => d <= (typed.length > 4 ? 2 : 1)).sort((a, b) => a[1] - b[1])[0]?.[0];
}

/** A parse error from node:util as a person would say it. */
function parseFailure(error: NodeJS.ErrnoException, args: string[]) {
  const option = /'(?:-\w, )?(-[^' ]+)/.exec(error.message)?.[1];
  const command = args.find(arg => Object.hasOwn(allowed, arg));
  const flags = command ? `Run \`arca ${command} --help\` to see its flags.` : 'Run `arca --help` to see the flags.';
  if (error.code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION' && option) return usage(`Unknown flag ${option}`, flags);
  if (error.code === 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE' && option) return usage(error.message.includes('does not take') ? `${option} doesn't take a value` : `${option} needs a value`, flags);
  return usage(error.message);
}

export async function main(args: string[]): Promise<number> {
  const terminal = new Terminal();
  let activeCommand = '';
  let lastActivityEvent = 0;
  let json = args.includes('--json'), events = args.includes('--events') && !json;
  const controller = new AbortController();
  const interrupt = () => controller.abort(new ArcaError('INTERRUPTED', 'Interrupted', 130, {}, 'Fingerprints read so far are kept. Run it again to pick up where it stopped.'));
  process.on('SIGINT', interrupt); process.on('SIGTERM', interrupt);
  const emit = (type: string, data: Record<string, unknown>) => console.log(JSON.stringify({ schemaVersion: 1, type, ...data }));
  try {
    let parsed;
    try {
      parsed = parseArgs({ args, allowPositionals: true, options: {
        home: { type: 'string' }, porter: { type: 'string' }, mirror: { type: 'string' },
        full: { type: 'boolean' }, find: { type: 'boolean' }, refresh: { type: 'boolean' }, fingerprint: { type: 'boolean' }, 'leave-out': { type: 'boolean' },
        title: { type: 'string' }, description: { type: 'string' },
        json: { type: 'boolean' }, events: { type: 'boolean' }, quiet: { type: 'boolean', short: 'q' },
        help: { type: 'boolean', short: 'h' }, color: { type: 'string' }, 'no-color': { type: 'boolean' },
      }});
    } catch (error) { throw parseFailure(error as NodeJS.ErrnoException, args); }
    const { values, positionals } = parsed;
    activeCommand = positionals[0] ?? '';
    if (values.color && !['auto', 'always', 'never'].includes(values.color)) throw usage(`Unknown color mode ${values.color}`, 'Use `--color auto`, `--color always`, or `--color never`.');
    terminal.configure({ mode: values['no-color'] ? 'never' : (values.color ?? 'auto') as ColorMode, quiet: values.quiet, home: values.home && homePath(values.home) });
    json = values.json ?? false; events = (values.events ?? false) && !json;
    if (values.events && values.json) throw usage('--json and --events can\'t be used together', 'Use `--json` for one result, or `--events` for progress as well.');
    if (values.help || !args.length || positionals[0] === 'help') {
      if (json) console.log(JSON.stringify({ schemaVersion: 1, command: 'help', help }));
      else if (events) emit('result', { command: 'help', result: { help } }); else terminal.help(help, positionals[0] === 'help' ? positionals[1] : positionals[0]);
      return 0;
    }
    const [command, ...inputs] = positionals;
    if (!Object.hasOwn(allowed, command ?? '')) {
      const near = command ? closest(command) : undefined;
      throw usage(command ? `Unknown command ${command}` : 'No command given', near ? `Did you mean \`arca ${near}\`?` : 'Run `arca --help` to see the commands.');
    }
    for (const flag of Object.keys(values)) if (!common.includes(flag) && !allowed[command].includes(flag)) throw usage(`${command} doesn't take --${flag}`, `Run \`arca ${command} --help\` to see its flags.`);
    const thing = takes[command] ?? 'accession';
    if (none.includes(command) ? inputs.length : optional.includes(command) ? inputs.length > 1 : inputs.length !== 1) {
      throw usage(none.includes(command) ? `${command} takes no arguments` : inputs.length ? `${command} takes one ${thing}` : `${command} needs ${/^[aeiou]/i.test(thing) ? 'an' : 'a'} ${thing}`,
        `Run \`arca ${command} --help\` to see what it takes.`);
    }
    if (command === 'survey' && !json && !events && !(process.stdin.isTTY && process.stderr.isTTY)) throw usage('survey needs a terminal', 'Use `--json` to print the totals and choices instead.');
    const context: Context = { home: values.home, signal: controller.signal,
      onActivity: (message, bytes, total) => {
        if (values.quiet) return;
        if (events && Date.now() - lastActivityEvent >= 500) { lastActivityEvent = Date.now(); emit('progress', { command, phase: 'activity', message, bytes, total }); }
        else if (!json && !events) terminal.activity(message, bytes, total);
      },
    };
    // Arca was Vestry: its catalog moves to Arca's folder the first time it runs.
    const moved = values.home ? undefined : await moveVestryHome();
    if (moved) {
      const message = `Moved your catalog from ${moved.from} to ${moved.to}`;
      if (events) emit('progress', { command, phase: 'moved', message, ...moved });
      else terminal.warn(message, 'Vestry is now called Arca.');
    }
    if (events && !values.quiet) emit('progress', { command, phase: 'started' });
    else if (!json && !events && !values.quiet && !['list', 'show', 'edit', 'forget', 'store'].includes(command) && !(command === 'intake' && !values.fingerprint)) {
      terminal.start(`${command}${positionals[1] ? ` ${positionals[1]}` : ''}`);
    }
    let result: Record<string, unknown>;
    switch (command) {
      case 'survey': {
        const session = await openSurvey(inputs[0], { ...context, refresh: values.refresh });
        // The map is a screen of its own; the summary prints once it closes.
        if (!json && !events) {
          terminal.stopActivity();
          // React's development build checks every render, which makes each keypress slow. Set before React loads.
          process.env.NODE_ENV ??= 'production';
          const { explore } = await import('./survey/app.js');
          await explore(session);
        }
        result = surveyResult(session);
        break;
      }
      case 'intake': {
        if (values.fingerprint) { result = await fingerprintFolders(inputs[0], context); break; }
        const within = inputs[0] ? await canonical(resolve(inputs[0])) : undefined, queue = await intakeQueue({ ...context, within });
        // At a terminal, intake is a screen of its own; the summary prints once it closes. Otherwise, and with nothing waiting, the list prints.
        if (json || events || !process.stdin.isTTY || !process.stderr.isTTY || !queue.tasks.length) { result = { status: 'waiting', ...queue }; break; }
        terminal.stopActivity();
        process.env.NODE_ENV ??= 'production';
        const [{ work }, { Intake }] = await Promise.all([import('./intake/app.js'), import('./intake/session.js')]);
        const intake = await Intake.open({ ...context, within }, queue.tasks);
        try { await work(intake); } finally { await intake.close(); }
        result = intake.summary();
        break;
      }
      case 'accession': result = await accessionFolder(inputs[0], { ...context, title: values.title, description: values.description, leaveOut: values['leave-out'] }); break;
      case 'list': result = { accessions: await listAccessions(context) }; break;
      case 'show': result = await showAccession(inputs[0], context); break;
      case 'edit': result = await editAccession(inputs[0], { title: values.title, description: values.description }, context); break;
      case 'check': result = await check(inputs[0], { ...context, full: values.full }); break;
      case 'count': result = await countAccession(inputs[0], { ...context, find: values.find }); break;
      case 'forget': result = await forgetAccession(inputs[0], context); break;
      case 'preserve': result = await (await import('./preserve.js')).preserve(inputs[0], { ...context, porter: values.porter, mirror: values.mirror }); break;
      case 'store': {
        const { store, storeMap } = await import('./store.js'), options = { ...context, porter: values.porter };
        // At a terminal, the whole store is a map, the survey's; the summary prints once it closes.
        if (!inputs[0] && !json && !events && process.stdin.isTTY && process.stderr.isTTY) {
          const session = await storeMap(options);
          if (session.walk.root.bytes) {
            process.env.NODE_ENV ??= 'production';
            await (await import('./survey/app.js')).explore(session);
          }
        }
        result = await store(inputs[0], options);
        break;
      }
      default: throw usage('Unknown command');
    }
    controller.signal.throwIfAborted();
    terminal.stopActivity();
    if (json) console.log(JSON.stringify({ schemaVersion: 1, command, ...result }));
    else if (events) emit('result', { command, result });
    else terminal.result(command, result);
    return exiting.includes(command) ? result.exitCode as number : 0;
  } catch (error) {
    terminal.stopActivity();
    const failure = diagnostic(controller.signal.aborted ? controller.signal.reason : error);
    const detail = { code: failure.code, message: failure.message, ...(failure.hint && { hint: failure.hint }), ...failure.details };
    if (json) console.log(JSON.stringify({ schemaVersion: 1, error: detail }));
    else if (events) emit('error', { error: detail });
    else terminal.error(activeCommand, failure);
    return failure.exitCode;
  } finally { terminal.stopActivity(); process.off('SIGINT', interrupt); process.off('SIGTERM', interrupt); }
}
