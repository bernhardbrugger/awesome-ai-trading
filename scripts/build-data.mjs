// Builds data/list.json, the machine-readable version of the list, from README.md.
// Usage: node scripts/build-data.mjs            write data/list.json, look up only repositories it has no facts for yet
//        node scripts/build-data.mjs --refresh  the same, but look up every repository again
//        node scripts/build-data.mjs --format   only check that every entry follows the format in CONTRIBUTING.md
//        node scripts/build-data.mjs --check    also fail when data/list.json does not match README.md
// Looking up repositories needs `gh`; --format and --check work offline.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const README = new URL('../README.md', import.meta.url);
const DATA = new URL('../data/list.json', import.meta.url);
// Headings whose bullets are not list entries.
const NOT_A_SECTION = new Set(['Start here', 'Contents', 'Contributing', 'License']);
const REPO_URL = /^https:\/\/github\.com\/([^/]+)\/([^/#?]+)\/?$/;
const LINK = /\[([^\]]+)\]\((https?:\/\/[^()\s]+)\)/g;

/** Says what is wrong with a bullet that starts with a link, or returns its parts. */
function parseEntry(line) {
  if (!line.startsWith('- ')) return { error: 'start the line with "- " (no indent, no other bullet character)' };
  const head = /^- \[([^\]]+)\]\((https?:\/\/[^()\s]+)\)( ⚠️)?/.exec(line);
  if (!head) return { error: 'expected "- [Name](https://...)"' };
  const rest = line.slice(head[0].length);
  if (!rest.trim()) return { error: 'the description is missing' };
  if (!rest.startsWith(' — ')) return { error: 'put " — " (space, em dash, space) between the link and the description' };
  const description = rest.slice(3).trim();
  if (!description.endsWith('.')) return { error: 'end the description with a period' };
  return { name: head[1], url: head[2], barelyMaintained: Boolean(head[3]), description };
}

/** Reads the entries of the list. Returns { entries, errors }; errors name the README line. */
export function parseList(markdown) {
  const entries = [];
  const errors = [];
  const seen = new Map();
  let section = null;
  let subsection = null;
  markdown.split('\n').forEach((line, i) => {
    const heading = /^(##|###) (.+?)\s*$/.exec(line);
    if (heading) {
      if (heading[1] === '##') [section, subsection] = [NOT_A_SECTION.has(heading[2]) ? null : heading[2], null];
      else subsection = heading[2];
      return;
    }
    // Bullets that do not start with a link are prose (checklist, strategy ideas).
    if (!section || !/^\s*[-*+]\s+\[/.test(line)) return;
    const entry = parseEntry(line.trimEnd());
    if (entry.error) {
      errors.push(`README.md:${i + 1}: ${entry.error}`);
      return;
    }
    const key = `${section}\n${subsection}\n${entry.url.replace(/\/$/, '').toLowerCase()}`;
    if (seen.has(key)) {
      errors.push(`README.md:${i + 1}: ${entry.url} is already listed in this section (line ${seen.get(key)})`);
      return;
    }
    seen.set(key, i + 1);
    const repo = REPO_URL.exec(entry.url);
    entries.push({
      name: entry.name,
      url: entry.url,
      section,
      subsection,
      description: entry.description.replace(LINK, '$1'),
      barely_maintained: entry.barelyMaintained,
      links: [...entry.description.matchAll(LINK)].map(([, text, url]) => ({ text, url })),
      repo: repo ? `${repo[1]}/${repo[2]}` : null,
    });
  });
  return { entries, errors };
}

/** Adds the repository facts (a Map from repo to facts) to the entries. */
export function withFacts(entries, facts) {
  return entries.map((entry) => ({ ...entry, github: entry.repo ? (facts.get(entry.repo) ?? null) : null }));
}

export const serialize = (entries) => `${JSON.stringify(entries, null, 2)}\n`;

/** Turns the answer of the GraphQL query below into facts; a repository that is gone or has moved is a problem. */
export function readFacts(repos, data, checked) {
  const facts = new Map();
  const problems = [];
  repos.forEach((repo, i) => {
    const r = data?.[`r${i}`];
    if (!r) {
      problems.push(`${repo}: not found on GitHub`);
      return;
    }
    if (r.nameWithOwner.toLowerCase() !== repo.toLowerCase()) problems.push(`${repo}: moved to ${r.nameWithOwner}, update the link`);
    facts.set(repo, {
      license: r.licenseInfo?.spdxId ?? null,
      last_commit: r.defaultBranchRef?.target?.committedDate?.slice(0, 10) ?? null,
      last_release: r.latestRelease?.publishedAt?.slice(0, 10) ?? null,
      archived: r.isArchived,
      checked,
    });
  });
  return { facts, problems };
}

function lookUp(repos) {
  if (!repos.length) return { facts: new Map(), problems: [] };
  const fields =
    'nameWithOwner isArchived licenseInfo{spdxId} latestRelease{publishedAt} defaultBranchRef{target{... on Commit{committedDate}}}';
  const parts = repos.map((repo, i) => {
    const [owner, name] = repo.split('/').map((s) => JSON.stringify(s));
    return `r${i}:repository(owner:${owner},name:${name}){${fields}}`;
  });
  let out;
  try {
    out = execFileSync('gh', ['api', 'graphql', '--input', '-'], {
      input: JSON.stringify({ query: `{${parts.join('\n')}}` }),
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch (e) {
    // gh exits with 1 when one repository is missing, but still prints the answer for the others.
    out = e.stdout;
    if (!out?.includes('"data"')) throw new Error(`gh could not look up the repositories: ${e.stderr || e.message}`);
  }
  return readFacts(repos, JSON.parse(out).data, new Date().toISOString().slice(0, 10));
}

function main(args) {
  const mode = args[0] ?? '';
  if (args.length > 1 || !['', '--refresh', '--format', '--check'].includes(mode)) {
    console.error('Usage: node scripts/build-data.mjs [--refresh | --format | --check]');
    return 2;
  }
  const { entries, errors } = parseList(fs.readFileSync(README, 'utf8'));
  if (errors.length) {
    console.error(errors.join('\n'));
    return 1;
  }
  if (mode === '--format') {
    console.log(`${entries.length} entries, all in the expected format.`);
    return 0;
  }
  const current = fs.existsSync(DATA) ? fs.readFileSync(DATA, 'utf8').replace(/\r\n/g, '\n') : '[]\n';
  const known = new Map(JSON.parse(current).filter((e) => e.repo && e.github).map((e) => [e.repo, e.github]));
  const repos = [...new Set(entries.map((e) => e.repo).filter(Boolean))];
  const missing = repos.filter((repo) => !known.has(repo));
  if (mode === '--check') {
    if (missing.length || serialize(withFacts(entries, known)) !== current) {
      console.error('data/list.json does not match README.md. Run: node scripts/build-data.mjs');
      return 1;
    }
    console.log(`data/list.json matches README.md (${entries.length} entries).`);
    return 0;
  }
  const { facts, problems } = lookUp(mode === '--refresh' ? repos : missing);
  if (problems.length) {
    console.error(`${problems.join('\n')}\nNothing written.`);
    return 1;
  }
  fs.mkdirSync(new URL('.', DATA), { recursive: true });
  fs.writeFileSync(DATA, serialize(withFacts(entries, new Map([...known, ...facts]))));
  console.log(`data/list.json written: ${entries.length} entries, ${facts.size} of ${repos.length} repositories looked up.`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
