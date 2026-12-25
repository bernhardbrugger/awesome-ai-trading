// Says in words what changed between two versions of the list, as Markdown: entries added, removed or moved,
// licences that changed, and projects that went quiet (no commit or release for 12 months).
// Usage: node scripts/changes.mjs                        the last commit against the data/list.json on disk
//        node scripts/changes.mjs 2026-12-01             the list on that day (end of day, UTC) against the one on disk
//        node scripts/changes.mjs v1 main                any two commits, tags or days
// Works offline, from the git history. Versions older than data/list.json are read from their README.md; those have
// no repository facts, so licences and activity cannot be compared and the report says so.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseList, withFacts } from './build-data.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DATA = 'data/list.json';
const YEAR_DAYS = 365;

const urlKey = (url) => url.replace(/\/$/, '').toLowerCase();
const place = (e) => (e.subsection ? `${e.section} > ${e.subsection}` : e.section);
const link = (e) => `[${e.name}](${e.url})`;
const licence = (id) => (id === null ? 'none found' : id === 'NOASSERTION' ? 'not recognised by GitHub' : id);

/** The last commit or release of a repository, whichever is later; null when neither is known. */
const lastActivity = (facts) => [facts.last_commit, facts.last_release].filter(Boolean).sort().pop() ?? null;

/** Whether a repository had been quiet for 12 months on the day it was looked up; null when that is unknown. */
export function isQuiet(facts) {
  const last = facts && lastActivity(facts);
  return last ? (Date.parse(facts.checked) - Date.parse(last)) / 86_400_000 > YEAR_DAYS : null;
}

/** Pairs the entries of two versions: by link and place, then by link (moved), then by name (new link). */
export function pair(before, after) {
  const pairs = [];
  let old = [...before];
  let rest = [...after];
  for (const key of [
    (e) => `${urlKey(e.url)}\n${place(e)}`,
    (e) => urlKey(e.url),
    (e) => `${e.name.toLowerCase()}\n${place(e)}`,
    (e) => e.name.toLowerCase(),
  ]) {
    rest = rest.filter((b) => {
      const a = old.find((candidate) => key(candidate) === key(b));
      if (!a) return true;
      old = old.filter((candidate) => candidate !== a);
      pairs.push([a, b]);
      return false;
    });
  }
  return { pairs, removed: old, added: rest };
}

/** Compares two versions, each { entries, unread }; unread holds the links of entries that could not be read. */
export function compare(before, after) {
  const unread = new Set([...before.unread, ...after.unread].map(urlKey));
  const { pairs, removed, added } = pair(before.entries, after.entries);
  const readable = (e) => !unread.has(urlKey(e.url));
  const result = {
    added: added.filter(readable),
    removed: removed.filter(readable),
    edited: [],
    reworded: [],
    licence: [],
    quiet: [],
    active: [],
    archived: [],
    unread: [...unread],
    notCompared: [],
  };
  const seen = new Set();
  for (const [a, b] of pairs) {
    const edits = [];
    if (a.name !== b.name) edits.push(`renamed from "${a.name}"`);
    if (urlKey(a.url) !== urlKey(b.url)) edits.push(`new link, was ${a.url}`);
    if (place(a) !== place(b)) edits.push(`moved from ${place(a)} to ${place(b)}`);
    if (a.barely_maintained !== b.barely_maintained) edits.push(b.barely_maintained ? 'now marked ⚠️ (barely maintained)' : 'no longer marked ⚠️');
    if (edits.length) result.edited.push({ entry: b, edits });
    if (a.description !== b.description) result.reworded.push(b);

    // A project can be listed in two sections; its repository is compared once.
    if (!b.repo || seen.has(b.repo.toLowerCase())) continue;
    seen.add(b.repo.toLowerCase());
    if (!a.github || !b.github) {
      result.notCompared.push(b);
      continue;
    }
    if (a.github.license !== b.github.license) result.licence.push({ entry: b, from: a.github.license, to: b.github.license });
    if (!a.github.archived && b.github.archived) result.archived.push(b);
    const [was, is] = [isQuiet(a.github), isQuiet(b.github)];
    if (was === false && is) result.quiet.push({ entry: b, last: lastActivity(b.github) });
    if (was && is === false) result.active.push({ entry: b, last: lastActivity(b.github) });
  }
  return result;
}

/** "2026-12-23", "2026-11-05 to 2026-12-23" or null: the days on which the repositories of a version were looked up. */
function checkedOn(entries) {
  const days = [...new Set(entries.map((e) => e.github?.checked).filter(Boolean))].sort();
  return days.length > 1 ? `${days[0]} to ${days.at(-1)}` : (days[0] ?? null);
}

export function report(before, after) {
  const c = compare(before, after);
  const lines = [`# Changes from ${before.label} to ${after.label}`, '', `${before.entries.length} entries before, ${after.entries.length} after.`];
  const section = (title, items, render) => {
    if (items.length) lines.push('', `## ${title} (${items.length})`, '', ...items.map((item) => `- ${render(item)}`));
  };
  section('Added', c.added, (e) => `${link(e)} (${place(e)}) — ${e.description}`);
  section('Removed', c.removed, (e) => `${link(e)} (${place(e)})`);
  section('Moved, renamed or marked', c.edited, ({ entry, edits }) => `${link(entry)}: ${edits.join('; ')}`);
  section('Licence changed', c.licence, ({ entry, from, to }) => `${link(entry)}: ${licence(from)} -> ${licence(to)}`);
  section('Went quiet (no commit or release for 12 months)', c.quiet, ({ entry, last }) => `${link(entry)}: last activity ${last}`);
  section('Active again', c.active, ({ entry, last }) => `${link(entry)}: last activity ${last}`);
  section('Archived on GitHub', c.archived, link);
  section('New description', c.reworded, link);
  if (lines.length === 3) lines.push('', 'No differences found.');

  const notes = [];
  if (c.unread.length) notes.push(`Not compared, because the line does not follow the list format in one of the versions: ${c.unread.join(', ')}`);
  if (c.notCompared.length) {
    notes.push(`Repositories whose licence and activity could not be compared, because one of the versions has no facts about them: ${c.notCompared.length}.`);
  }
  const [from, to] = [checkedOn(before.entries), checkedOn(after.entries)];
  if (from && from === to) {
    notes.push(`Both versions carry repository facts from ${to}, so licence and activity changes cannot show. Run \`node scripts/build-data.mjs --refresh\` first.`);
  } else if (from && to) {
    notes.push(`Repository facts were looked up on ${from} (before) and ${to} (after); quiet is judged on those days.`);
  }
  if (notes.length) lines.push('', '## Notes', '', ...notes.map((note) => `- ${note}`));
  return `${lines.join('\n')}\n`;
}

/** Reads a README version; entries that do not follow the format are kept as links in `unread`. */
export function fromReadme(markdown) {
  const { entries, errors } = parseList(markdown);
  const rows = markdown.split('\n');
  const unread = errors.map((error) => {
    const row = rows[Number(/^README\.md:(\d+):/.exec(error)[1]) - 1];
    return /\]\(([^()\s]+)\)/.exec(row)?.[1] ?? row.trim();
  });
  return { entries: withFacts(entries, new Map()), unread };
}

const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'pipe'] });

function resolve(version) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(version)) {
    if (Number.isNaN(Date.parse(version))) throw new Error(`${version} is not a day.`);
    const commit = git('rev-list', '-1', `--before=${version}T23:59:59Z`, 'HEAD').trim();
    if (!commit) throw new Error(`The history has no commit on or before ${version}.`);
    return commit;
  }
  try {
    return git('rev-parse', '--verify', '--quiet', '--end-of-options', `${version}^{commit}`).trim();
  } catch {
    throw new Error(`${version} is not a commit, tag, branch or day (YYYY-MM-DD) in this repository.`);
  }
}

function load(version) {
  const commit = resolve(version);
  const label = commit.startsWith(version) ? version : `${version} (${commit.slice(0, 7)})`;
  const files = git('ls-tree', '-r', '--name-only', commit).split('\n');
  if (files.includes(DATA)) return { label, entries: JSON.parse(git('show', `${commit}:${DATA}`)), unread: [] };
  if (files.includes('README.md')) return { label, ...fromReadme(git('show', `${commit}:README.md`)) };
  throw new Error(`${label} has neither ${DATA} nor README.md.`);
}

function main(args) {
  if (args.length > 2 || args.some((arg) => arg.startsWith('-'))) {
    console.error('Usage: node scripts/changes.mjs [OLD [NEW]]   (commit, tag, branch or YYYY-MM-DD)');
    return 2;
  }
  try {
    const before = load(args[0] ?? 'HEAD');
    const after = args[1]
      ? load(args[1])
      : { label: `${DATA} on disk`, entries: JSON.parse(fs.readFileSync(path.join(ROOT, DATA), 'utf8')), unread: [] };
    process.stdout.write(report(before, after));
    return 0;
  } catch (e) {
    console.error(e.message);
    return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
