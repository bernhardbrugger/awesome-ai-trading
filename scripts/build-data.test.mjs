// Run with: node --test scripts/build-data.test.mjs   (offline)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { parseList, readFacts, serialize, withFacts } from './build-data.mjs';

const list = (...lines) => ['## Tools', '', ...lines].join('\n');
const errorOf = (line) => parseList(list(line)).errors;

test('an entry carries its name, place, description, links and repository', () => {
  const { entries, errors } = parseList(
    ['## Data', '### Austria', '- [A (old B)](https://github.com/o/r.js) ⚠️ — Text by [C](https://c.org/x), done.'].join('\r\n'),
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(entries, [
    {
      name: 'A (old B)',
      url: 'https://github.com/o/r.js',
      section: 'Data',
      subsection: 'Austria',
      description: 'Text by C, done.',
      barely_maintained: true,
      links: [{ text: 'C', url: 'https://c.org/x' }],
      repo: 'o/r.js',
    },
  ]);
});

test('only a link to the repository itself counts as a repository', () => {
  const { entries } = parseList(
    list('- [A](https://example.org) — Code: [A](https://github.com/o/a).', '- [B](https://github.com/o/b/tree/main/x) — Folder.', '- [C](https://github.com/o/c/) — Slash.'),
  );
  assert.deepEqual(entries.map((e) => e.repo), [null, null, 'o/c']);
});

test('a new section ends the subsection before it', () => {
  const { entries } = parseList('## A\n### Sub\n- [X](https://x.org) — X.\n## B\n- [Y](https://y.org) — Y.');
  assert.deepEqual(entries.map((e) => [e.section, e.subsection]), [['A', 'Sub'], ['B', null]]);
});

test('contents, tables and prose bullets are not entries', () => {
  const { entries, errors } = parseList(
    ['## Contents', '- [Tools](#tools)', '## Tools', '| [T](https://t.org) | x |', '- Checklist: read [this](https://x.org)', '- **Idea:** text'].join('\n'),
  );
  assert.deepEqual([entries, errors], [[], []]);
});

test('each format mistake is reported with its line and reason', () => {
  assert.match(errorOf('- [A](https://a.org) - Hyphen.')[0], /^README\.md:3: put " — "/);
  assert.match(errorOf('- [A](https://a.org)')[0], /description is missing/);
  assert.match(errorOf('- [A](https://a.org) — No period')[0], /period/);
  assert.match(errorOf('* [A](https://a.org) — Star.')[0], /start the line with/);
  assert.match(errorOf('  - [A](https://a.org) — Indented.')[0], /start the line with/);
  assert.match(errorOf('- [A](a.org) — No scheme.')[0], /expected/);
});

test('the same link twice in a section is a mistake, in two sections it is not', () => {
  const twice = parseList(list('- [A](https://a.org/x) — One.', '- [B](https://a.org/X/) — Two.'));
  assert.match(twice.errors[0], /README\.md:4: .*already listed .*line 3/);
  assert.deepEqual(parseList('## A\n- [X](https://x.org) — X.\n## B\n- [X](https://x.org) — X.').errors, []);
});

const answer = (over) => ({
  nameWithOwner: 'o/a',
  isArchived: false,
  licenseInfo: { spdxId: 'MIT' },
  latestRelease: { publishedAt: '2026-02-03T04:05:06Z' },
  defaultBranchRef: { target: { committedDate: '2026-01-02T03:04:05Z' } },
  ...over,
});

test('facts are read from the GitHub answer, and what is unknown stays null', () => {
  const { facts, problems } = readFacts(
    ['O/a', 'o/b'],
    { r0: answer(), r1: answer({ nameWithOwner: 'o/b', isArchived: true, licenseInfo: null, latestRelease: null, defaultBranchRef: null }) },
    '2026-03-01',
  );
  assert.deepEqual(problems, []);
  assert.deepEqual(facts.get('O/a'), { license: 'MIT', last_commit: '2026-01-02', last_release: '2026-02-03', archived: false, checked: '2026-03-01' });
  assert.deepEqual(facts.get('o/b'), { license: null, last_commit: null, last_release: null, archived: true, checked: '2026-03-01' });
});

test('a repository that is gone or has moved is a problem', () => {
  const { problems } = readFacts(['o/gone', 'o/old'], { r0: null, r1: answer({ nameWithOwner: 'new/name' }) }, '2026-03-01');
  assert.match(problems[0], /o\/gone: not found/);
  assert.match(problems[1], /o\/old: moved to new\/name/);
});

test('entries without facts get null, and the file ends with a newline', () => {
  const entries = parseList(list('- [A](https://github.com/o/a) — A.', '- [B](https://b.org) — B.')).entries;
  const out = withFacts(entries, new Map([['o/a', { license: 'MIT' }]]));
  assert.deepEqual(out.map((e) => e.github), [{ license: 'MIT' }, null]);
  assert.ok(serialize(out).endsWith(']\n'));
});

test('every linked bullet of the real list is read', () => {
  const readme = fs.readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  const body = readme.slice(readme.indexOf('## LLMs & AI Agents'), readme.indexOf('## Contributing'));
  const { entries, errors } = parseList(readme);
  assert.deepEqual(errors, []);
  assert.ok(entries.length > 100);
  assert.equal(entries.length, body.match(/^- \[/gm).length);
});
