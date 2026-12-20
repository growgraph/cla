const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const lib = require('../.github/scripts/lib.js');
const check = require('../.github/scripts/check.js');
const harvest = require('../.github/scripts/harvest.js');
const { fakeGithub, fakeCore } = require('./fake-github.js');

const LIST = lib.SIGNATURES_PATH;
const ALICE = { id: 1, login: 'alice', type: 'User' };
const BOB = { id: 2, login: 'bob', type: 'User' };

function record(user, signedAt, source) {
  return { login: user.login, id: user.id, cla: lib.CLA_VERSION, signed_at: signedAt, comment: `c-${user.login}`, ...(source ? { source } : {}) };
}

function listFile(entries) {
  return `${JSON.stringify(entries, null, 2)}\n`;
}

function pullRequest(user) {
  return { number: 7, user, head: { sha: 'head-sha' }, html_url: 'https://example.test/pr/7' };
}

function commitBy(user) {
  return { author: user, commit: { author: { name: user.login, email: `${user.login}@example.test` } } };
}

function prContext(repo, user) {
  return { repo: { owner: 'growgraph', repo }, eventName: 'pull_request_target', payload: { pull_request: pullRequest(user) } };
}

function commentContext(repo, user, body) {
  return {
    repo: { owner: 'growgraph', repo },
    eventName: 'issue_comment',
    payload: {
      issue: { number: 7, pull_request: {} },
      comment: { user, body, created_at: '2026-12-21T10:00:00Z', html_url: 'https://example.test/c/1' },
    },
  };
}

test('normalize ignores case, spacing and a final full stop', () => {
  assert.equal(lib.normalize('  I have read the Growgraph CLA   and I accept it '), lib.normalize(lib.SIGN_PHRASE));
});

test('mergeSignatures keeps the earliest acceptance per user and fills the source', () => {
  const merged = lib.mergeSignatures([
    { list: [record(ALICE, '2026-12-02T00:00:00Z')], source: 'ontocast' },
    { list: [record(ALICE, '2026-12-01T00:00:00Z'), record(BOB, '2026-11-01T00:00:00Z', 'graflo')], source: 'suthing' },
  ]);
  assert.deepEqual(merged.map((e) => [e.login, e.signed_at, e.source]), [
    ['bob', '2026-11-01T00:00:00Z', 'graflo'],
    ['alice', '2026-12-01T00:00:00Z', 'suthing'],
  ]);
});

test('an acceptance in the shared list passes a pull request in another repository', async () => {
  const { github, state } = fakeGithub({
    repos: {
      cla: { branches: { main: {}, signatures: { [LIST]: listFile([record(ALICE, '2026-12-01T00:00:00Z', 'graflo')]) } } },
      pelinker: { branches: { main: {} } },
    },
    commits: [commitBy(ALICE)],
  });
  await check({ github, context: prContext('pelinker', ALICE), core: fakeCore() });
  assert.equal(state.statuses.at(-1).state, 'success');
  assert.equal(state.comments.length, 0);
});

test('an acceptance not yet harvested is found in another public repository', async () => {
  const { github, state } = fakeGithub({
    repos: {
      cla: { branches: { main: {} } },
      graflo: { branches: { main: {}, 'cla-signatures': { [LIST]: listFile([record(ALICE, '2026-12-01T00:00:00Z')]) } } },
      pelinker: { branches: { main: {} } },
    },
    commits: [commitBy(ALICE)],
  });
  await check({ github, context: prContext('pelinker', ALICE), core: fakeCore() });
  assert.equal(state.statuses.at(-1).state, 'success');
});

test('a missing acceptance fails the check and comments with the canonical link', async () => {
  const { github, state } = fakeGithub({
    repos: { cla: { branches: { main: {} } }, pelinker: { branches: { main: {} } } },
    commits: [commitBy(BOB)],
  });
  await check({ github, context: prContext('pelinker', BOB), core: fakeCore() });
  assert.equal(state.statuses.at(-1).state, 'failure');
  assert.match(state.comments[0].body, /@bob/);
  assert.ok(state.comments[0].body.includes(lib.CANONICAL_CLA_URL));
});

test('write access exempts a contributor', async () => {
  const { github, state } = fakeGithub({
    repos: { cla: { branches: { main: {} } }, pelinker: { branches: { main: {} } } },
    commits: [commitBy(BOB)],
    collaborators: { bob: 'write' },
  });
  await check({ github, context: prContext('pelinker', BOB), core: fakeCore() });
  assert.equal(state.statuses.at(-1).state, 'success');
});

test('the acceptance comment is recorded locally, with its source, and passes the pull request', async () => {
  const { github, state } = fakeGithub({
    repos: { cla: { branches: { main: {} } }, schewea: { private: true, branches: { main: {} } } },
    commits: [commitBy(BOB)],
  });
  state.pullRequests[7] = pullRequest(BOB);
  await check({ github, context: commentContext('schewea', BOB, lib.SIGN_PHRASE), core: fakeCore() });
  const local = JSON.parse(state.repos.schewea.branches['cla-signatures'][LIST]);
  assert.deepEqual(local.map((e) => [e.login, e.source]), [['bob', 'schewea']]);
  assert.equal(state.statuses.at(-1).state, 'success');
});

test('an unreadable shared list is a warning, not a failure', async () => {
  const { github, state } = fakeGithub({
    repos: {
      cla: { branches: { main: {} } },
      pelinker: { branches: { main: {}, 'cla-signatures': { [LIST]: listFile([record(ALICE, '2026-12-01T00:00:00Z')]) } } },
    },
    commits: [commitBy(ALICE)],
    failReads: new Set(['cla']),
  });
  const core = fakeCore();
  await check({ github, context: prContext('pelinker', ALICE), core });
  assert.equal(state.statuses.at(-1).state, 'success');
  assert.equal(core.log.warning.length, 1);
});

test('harvest merges public lists into the shared list and skips private repositories', async () => {
  const canonical = fs.readFileSync(path.join(__dirname, '..', 'CLA.md'));
  const cwd = process.cwd();
  process.chdir(path.join(__dirname, '..'));
  try {
    const { github, state } = fakeGithub({
      repos: {
        cla: { branches: { main: {} } },
        graflo: { branches: { main: { 'CLA.md': canonical.toString('utf8'), '.github/workflows/cla.yml': 'x' }, 'cla-signatures': { [LIST]: listFile([record(ALICE, '2026-11-28T20:50:09Z')]) } } },
        ontocast: { branches: { main: { 'CLA.md': 'an old text', '.github/workflows/cla.yml': 'x' } } },
        schewea: { private: true, branches: { main: {}, 'cla-signatures': { [LIST]: listFile([record(BOB, '2026-12-01T00:00:00Z')]) } } },
      },
    });
    await harvest({ github, core: fakeCore() });
    const shared = JSON.parse(state.repos.cla.branches.signatures[LIST]);
    assert.deepEqual(shared.map((e) => [e.login, e.source]), [['alice', 'graflo']]);
    assert.equal(state.issues.length, 1);
    assert.match(state.issues[0].body, /ontocast/);
    assert.doesNotMatch(state.issues[0].body, /graflo\b.*differs/);

    // A second run with nothing new writes nothing; fixing the copy closes the issue.
    const writes = state.writes.length;
    state.repos.ontocast.branches.main['CLA.md'] = canonical.toString('utf8');
    await harvest({ github, core: fakeCore() });
    assert.equal(state.writes.length, writes);
    assert.equal(state.issues[0].state, 'closed');
  } finally {
    process.chdir(cwd);
  }
});
