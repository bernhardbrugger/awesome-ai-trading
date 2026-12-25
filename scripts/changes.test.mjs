// Run with: node --test scripts/changes.test.mjs   (offline)
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { compare, fromReadme, isQuiet, report } from './changes.mjs';
import { serialize } from './build-data.mjs';

const facts = (over) => ({ license: 'MIT', last_commit: '2026-06-01', last_release: null, archived: false, checked: '2026-12-01', ...over });
const entry = (name, over) => ({
  name,
  url: `https://github.com/o/${name}`,
  section: 'Tools',
  subsection: null,
  description: `${name}.`,
  barely_maintained: false,
  links: [],
  repo: `o/${name}`,
  github: facts(),
  ...over,
});
const version = (...entries) => ({ label: 'x', entries, unread: [] });
const names = (entries) => entries.map((e) => e.name);
/** The names in each part of the result that is not empty. */
const parts = (result) =>
  Object.fromEntries(
    Object.entries(result)
      .filter(([, items]) => items.length)
      .map(([part, items]) => [part, items.map((i) => i.entry?.name ?? i.name ?? i)]),
  );

test('added and removed entries are named, the others are not', () => {
  assert.deepEqual(parts(compare(version(entry('a'), entry('b')), version(entry('b'), entry('c')))), { added: ['c'], removed: ['a'] });
});

test('the same list in another order has no changes', () => {
  assert.deepEqual(parts(compare(version(entry('a'), entry('b')), version(entry('b'), entry('a')))), {});
  assert.match(report(version(entry('a')), version(entry('a'))), /No differences found/);
});

test('a moved, renamed, relinked or marked entry is an edit, not a removal and an addition', () => {
  const edits = (over) => {
    const result = compare(version(entry('a')), version(entry('a', over)));
    assert.deepEqual(names([...result.added, ...result.removed]), []);
    return result.edited.map((e) => e.edits.join('; ')).join();
  };
  assert.equal(edits({ section: 'Data', subsection: 'Austria' }), 'moved from Tools to Data > Austria');
  assert.equal(edits({ name: 'A2' }), 'renamed from "a"');
  assert.equal(edits({ url: 'https://github.com/new/a', repo: 'new/a' }), 'new link, was https://github.com/o/a');
  assert.equal(edits({ url: 'https://github.com/new/a', section: 'Data' }), 'new link, was https://github.com/o/a; moved from Tools to Data');
  assert.equal(edits({ name: 'A2', section: 'Data' }), 'renamed from "a"; moved from Tools to Data');
  assert.equal(edits({ url: 'https://github.com/O/A/' }), '');
  assert.equal(edits({ barely_maintained: true }), 'now marked ⚠️ (barely maintained)');
  assert.equal(compare(version(entry('a', { barely_maintained: true })), version(entry('a'))).edited[0].edits[0], 'no longer marked ⚠️');
});

test('a new description is reported by name only', () => {
  const result = compare(version(entry('a')), version(entry('a', { description: 'Better.' })));
  assert.deepEqual(parts(result), { reworded: ['a'] });
});

test('a project listed in two sections loses only the entry that went', () => {
  const [one, two] = [entry('a'), entry('a', { section: 'Data' })];
  const result = compare(version(one, two), version(two));
  assert.deepEqual(result.removed, [one]);
  assert.deepEqual(result.edited, []);
});

test('two entries that share a name are not mixed up', () => {
  const [one, two] = [entry('a'), entry('a', { url: 'https://a.org', section: 'Data', repo: null, github: null })];
  assert.deepEqual(parts(compare(version(one, two), version(two, one))), {});
  const moved = compare(version(one, two), version({ ...two, url: 'https://new.org' }, one));
  assert.deepEqual(moved.edited.map((e) => e.edits), [['new link, was https://a.org']]);
  const relinked = compare(version(one, two), version({ ...two, url: 'https://new.org' }, { ...one, url: 'https://new.org/tool' }));
  assert.deepEqual(relinked.edited.map((e) => e.edits), [['new link, was https://a.org'], ['new link, was https://github.com/o/a']]);
});

test('a licence change is reported once per repository, also to and from "none"', () => {
  const twice = (license) => version(entry('a', { github: facts({ license }) }), entry('a', { section: 'Data', github: facts({ license }) }));
  assert.deepEqual(compare(twice('MIT'), twice(null)).licence.map(({ from, to }) => [from, to]), [['MIT', null]]);
  assert.deepEqual(compare(twice(null), twice('MIT')).licence.map(({ from, to }) => [from, to]), [[null, 'MIT']]);
  const text = report(twice('NOASSERTION'), twice(null));
  assert.match(text, /## Licence changed \(1\)\n\n- \[a\]\(https:\/\/github\.com\/o\/a\): not recognised by GitHub -> none found\n/);
});

test('quiet means more than 12 months without a commit or release on the day of the look-up', () => {
  assert.equal(isQuiet(facts({ last_commit: '2025-12-01' })), false); // 365 days
  assert.equal(isQuiet(facts({ last_commit: '2025-11-30' })), true);
  assert.equal(isQuiet(facts({ last_commit: '2020-01-01', last_release: '2026-01-01' })), false);
  assert.equal(isQuiet(facts({ last_commit: '2026-01-01', last_release: '2020-01-01' })), false);
  assert.equal(isQuiet(facts({ last_commit: null })), null);
  assert.equal(isQuiet(null), null);
});

test('going quiet and waking up are changes, staying quiet is not', () => {
  const at = (last_commit, checked) => version(entry('a', { github: facts({ last_commit, checked }) }));
  assert.deepEqual(parts(compare(at('2025-06-01', '2026-01-01'), at('2025-06-01', '2026-12-01'))), { quiet: ['a'] });
  assert.deepEqual(parts(compare(at('2025-06-01', '2026-12-01'), at('2026-12-02', '2026-12-03'))), { active: ['a'] });
  assert.deepEqual(parts(compare(at('2025-06-01', '2026-12-01'), at('2025-06-01', '2026-12-03'))), {});
  assert.deepEqual(parts(compare(at(null, '2026-12-01'), at('2020-01-01', '2026-12-03'))), {});
  assert.deepEqual(parts(compare(at('2020-01-01', '2026-12-01'), at(null, '2026-12-03'))), {});
});

test('a repository that was archived is reported once, when it happens', () => {
  const at = (archived) => version(entry('a', { github: facts({ archived }) }));
  assert.deepEqual(parts(compare(at(false), at(true))), { archived: ['a'] });
  assert.deepEqual(parts(compare(at(true), at(true))), {});
});

test('without facts in one version nothing is claimed about licence or activity', () => {
  const quiet = facts({ license: 'GPL-3.0', last_commit: '2020-01-01', archived: true });
  const [before, after] = [version(entry('a', { github: null })), version(entry('a', { github: quiet }))];
  assert.deepEqual(parts(compare(before, after)), { notCompared: ['a'] });
  assert.match(report(before, after), /activity could not be compared, .*: 1\./);
});

test('the report says when the facts are from the same day, and otherwise names both days', () => {
  const at = (checked) => version(entry('a', { github: facts({ checked }) }));
  assert.match(report(at('2026-12-01'), at('2026-12-01')), /Both versions carry repository facts from 2026-12-01, .*--refresh/);
  assert.match(report(at('2026-11-01'), at('2026-12-01')), /looked up on 2026-11-01 \(before\) and 2026-12-01 \(after\)/);
});

test('a line an old README got wrong is named, not reported as added or removed', () => {
  const old = fromReadme('## Tools\n- [a](https://a.org)\n- [b](https://b.org) — B.');
  const now = fromReadme('## Tools\n- [a](https://a.org) — A.\n- [b](https://b.org) — B.');
  assert.deepEqual(old.unread, ['https://a.org']);
  assert.deepEqual(parts(compare(old, now)), { unread: ['https://a.org'] });
  assert.deepEqual(parts(compare(now, old)), { unread: ['https://a.org'] });
  assert.match(report({ label: 'o', ...old }, { label: 'n', ...now }), /Not compared, .*: https:\/\/a\.org/);
});

test('the command compares days, commits and the file on disk in a real git history', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'changes-'));
  try {
    const run = (cmd, args, env) => spawnSync(cmd, args, { cwd: dir, encoding: 'utf8', env: { ...process.env, ...env } });
    const write = (file, text) => {
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      fs.writeFileSync(path.join(dir, file), text);
    };
    const commit = (day) => {
      run('git', ['add', '-A']);
      const date = `${day}T12:00:00Z`;
      const id = ['-c', 'user.name=t', '-c', 'user.email=t@example.org', '-c', 'commit.gpgsign=false'];
      const done = run('git', [...id, 'commit', '-qm', day], { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date });
      assert.equal(done.status, 0, done.stderr);
    };
    const changes = (...args) => run(process.execPath, ['scripts/changes.mjs', ...args]);

    for (const file of ['changes.mjs', 'build-data.mjs']) write(`scripts/${file}`, fs.readFileSync(fileURLToPath(new URL(file, import.meta.url))));
    run('git', ['init', '-q']);
    write('README.md', '## Tools\n- [a](https://github.com/o/a) — a.\n');
    commit('2026-01-10');
    write('data/list.json', serialize([entry('a'), entry('b')]));
    commit('2026-02-10');
    write('data/list.json', serialize([entry('b'), entry('c')]));

    const fromReadmeToData = changes('2026-01-31', '2026-02-10');
    assert.equal(fromReadmeToData.status, 0, fromReadmeToData.stderr);
    assert.match(fromReadmeToData.stdout, /1 entries before, 2 after\.\n\n## Added \(1\)\n\n- \[b\]/);
    assert.match(changes().stdout, /## Added \(1\)\n\n- \[c\].*\n\n## Removed \(1\)\n\n- \[a\]/);
    assert.match(changes('HEAD~1').stdout, /## Added \(2\)/);
    assert.match(changes('HEAD', 'HEAD').stdout, /No differences found/);

    assert.match(changes('2026-01-09').stderr, /no commit on or before 2026-01-09/);
    assert.match(changes('2026-13-40').stderr, /not a day/);
    assert.match(changes('nope').stderr, /nope is not a commit/);
    assert.equal(changes('nope').status, 1);
    assert.equal(changes('--help').status, 2);
    assert.equal(changes('a', 'b', 'c').status, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
