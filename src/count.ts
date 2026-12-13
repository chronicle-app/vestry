import { join, relative, sep } from 'node:path';
import { sourceOf, withAccession } from './accessions.js';
import { chronicleVersion, scanExports, surveyExport, type KindSurvey } from './chronicle.js';
import { diagnostic } from './errors.js';
import { within } from './fs-util.js';
import type { Context } from './home.js';

/** A Chronicle source that reads an export in an accession, kept by the accession's tip. */
export interface Reader {
  source: string; strategy: string; plugin: string; status: string;
  /** Where the export starts in the accession's folder, with `/`; empty for the whole folder. */
  root: string;
  /** The run's options besides its input, as Chronicle's scan bound them. */
  options: Record<string, unknown>;
  files?: string[]; layout?: string; pluginVersion?: string;
}
export interface ReaderCount {
  source: string; strategy: string; root: string; pluginVersion?: string;
  outcome: 'counted' | 'no-answer' | 'failed' | 'skipped'; reason?: string;
  survey?: Record<string, KindSurvey>;
}

/**
 * Each export Chronicle finds in a folder, as a reader. A root outside the
 * folder is dropped: Chronicle looks above a folder that holds no export,
 * for the export that folder is in.
 */
async function findReaders(folder: string, signal?: AbortSignal): Promise<Reader[]> {
  const readers: Reader[] = [];
  for (const row of await scanExports(folder, signal)) {
    if (!row.root || !within(row.root, folder)) continue;
    const { input: _input, ...options } = row.config;
    readers.push({ source: row.source, strategy: row.strategy, plugin: row.plugin, status: row.status, root: relative(folder, row.root).split(sep).join('/'), options,
      ...(row.evidence?.files && { files: row.evidence.files }), ...(row.layout && { layout: row.layout }), ...(row.pluginVersion && { pluginVersion: row.pluginVersion }) });
  }
  return readers;
}

/**
 * Count what each export in an accession holds, with Chronicle, reading its
 * folder where it is. Readers are found the first time, and again when its
 * files change or with `find`. Each count is kept in the catalog. Nothing on
 * disk changes.
 */
export async function countAccession(ref: string, context: Context & { find?: boolean } = {}): Promise<Record<string, unknown>> {
  return withAccession(ref, context, async (accession, catalog, named) => {
    const startedAt = new Date().toISOString(), chronicle = await chronicleVersion(context.signal);
    const folder = (await sourceOf(accession, catalog, named)).location;
    const kept = context.find ? undefined : catalog.readers(accession.tip);
    let readers = kept?.readers as Reader[] | undefined;
    if (!readers) {
      context.onActivity?.('Finding exports with Chronicle…');
      readers = await findReaders(folder, context.signal);
      // Finding none isn't kept: a newer Chronicle may find some.
      if (readers.length) catalog.saveReaders(accession.tip, chronicle, readers);
    }
    const results: ReaderCount[] = [];
    for (const reader of readers) {
      const base = { source: reader.source, strategy: reader.strategy, root: reader.root };
      if (reader.status !== 'ready') {
        results.push({ ...base, outcome: 'skipped', reason: reader.status === 'unsupported' ? 'Chronicle recognizes this export but can\'t read it yet' : `Chronicle reports it as ${reader.status}` });
        continue;
      }
      context.onActivity?.(`Counting ${reader.source}…`);
      try {
        const row = await surveyExport(reader.source, reader.strategy, join(folder, ...reader.root.split('/').filter(Boolean)), reader.options, context.signal);
        results.push({ ...base, ...(row.pluginVersion && { pluginVersion: row.pluginVersion }), ...(row.survey ? { outcome: 'counted', survey: row.survey } : { outcome: row.error ? 'failed' : 'no-answer', reason: row.error ?? 'Chronicle can\'t say how much it holds' }) });
      } catch (error) {
        const failure = diagnostic(context.signal?.aborted ? context.signal.reason : error);
        if (failure.code !== 'CHRONICLE_FAILED') throw failure;
        results.push({ ...base, outcome: 'failed', reason: [failure.message, failure.hint].filter(Boolean).join('. ') });
      }
    }
    const endedAt = new Date().toISOString();
    catalog.recordCount({ number: accession.number, tip: accession.tip, at: endedAt, chronicle, readers: results });
    return {
      number: accession.number, name: accession.name, path: folder, tip: accession.tip, chronicle, startedAt, endedAt,
      foundReaders: !kept, readers: results, exitCode: results.some(r => r.outcome === 'failed') ? 1 : 0,
    };
  });
}
