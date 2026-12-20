// Shared by check.js (run in every repository through the reusable workflow) and harvest.js (run
// in growgraph/cla). Pure helpers are exported for test/lib.test.js.

const CLA_VERSION = 'v1.0';
const SIGN_PHRASE = 'I have read the Growgraph CLA and I accept it.';
const RECHECK_PHRASE = 'recheck cla';
const SIGNATURES_PATH = `signatures/cla-${CLA_VERSION}.json`;
// Each repository records the acceptances made in its pull requests on this branch.
const LOCAL_BRANCH = 'cla-signatures';
// growgraph/cla keeps the merged list of every public repository's acceptances on this branch.
const CENTRAL = { owner: 'growgraph', repo: 'cla', branch: 'signatures' };
const CANONICAL_CLA_URL = `https://github.com/${CENTRAL.owner}/${CENTRAL.repo}/blob/main/CLA.md`;

function normalize(text) {
  return text.trim().replace(/\s+/g, ' ').replace(/\.$/, '').toLowerCase();
}

function isBot(user) {
  return user.type === 'Bot' || user.login.endsWith('[bot]');
}

// Merges acceptance lists by GitHub user id, keeping the earliest acceptance of each user (the
// first record is the one that binds; later ones add nothing). A record without `source` takes
// the given default. Returns a new list sorted by acceptance time.
function mergeSignatures(lists) {
  const byId = new Map();
  for (const { list, source } of lists) {
    for (const entry of list) {
      const record = entry.source ? entry : { ...entry, source };
      const current = byId.get(record.id);
      if (!current || record.signed_at < current.signed_at) byId.set(record.id, record);
    }
  }
  return [...byId.values()].sort((a, b) => a.signed_at.localeCompare(b.signed_at));
}

function encodeList(list) {
  return Buffer.from(`${JSON.stringify(list, null, 2)}\n`).toString('base64');
}

// Reads an acceptance list. A missing repository, branch or file is an empty list; any other
// error propagates.
async function loadList(github, { owner, repo, branch }) {
  try {
    const { data } = await github.rest.repos.getContent({
      owner, repo, path: SIGNATURES_PATH, ref: branch,
    });
    return { sha: data.sha, list: JSON.parse(Buffer.from(data.content, 'base64').toString('utf8')) };
  } catch (error) {
    if (error.status === 404) return { sha: undefined, list: [] };
    throw error;
  }
}

// Creates `branch` as an orphan holding only an empty list, so the branch never carries the
// default branch's files.
async function ensureBranch(github, { owner, repo, branch }) {
  try {
    await github.rest.repos.getBranch({ owner, repo, branch });
    return;
  } catch (error) {
    if (error.status !== 404) throw error;
  }
  const { data: blob } = await github.rest.git.createBlob({
    owner, repo, content: encodeList([]), encoding: 'base64',
  });
  const { data: tree } = await github.rest.git.createTree({
    owner, repo, tree: [{ path: SIGNATURES_PATH, mode: '100644', type: 'blob', sha: blob.sha }],
  });
  const { data: commit } = await github.rest.git.createCommit({
    owner, repo, message: `CLA ${CLA_VERSION}: acceptance list`, tree: tree.sha, parents: [],
  });
  await github.rest.git.createRef({ owner, repo, ref: `refs/heads/${branch}`, sha: commit.sha });
}

// Writes a list computed from the current one. `update(list)` returns the new list, or null when
// nothing changes. Concurrent writers race on the file's sha; the loser re-reads and retries.
async function updateList(github, location, message, update) {
  await ensureBranch(github, location);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const { sha, list } = await loadList(github, location);
    const next = update(list);
    if (next === null) return false;
    try {
      await github.rest.repos.createOrUpdateFileContents({
        owner: location.owner,
        repo: location.repo,
        branch: location.branch,
        path: SIGNATURES_PATH,
        message,
        content: encodeList(next),
        sha,
      });
      return true;
    } catch (error) {
      if (error.status !== 409 && error.status !== 422) throw error;
    }
  }
  throw new Error(`Could not update ${SIGNATURES_PATH} in ${location.owner}/${location.repo}`);
}

module.exports = {
  CLA_VERSION,
  SIGN_PHRASE,
  RECHECK_PHRASE,
  SIGNATURES_PATH,
  LOCAL_BRANCH,
  CENTRAL,
  CANONICAL_CLA_URL,
  normalize,
  isBot,
  mergeSignatures,
  loadList,
  updateList,
};
