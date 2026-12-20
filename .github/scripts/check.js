// CLA check for pull requests, run by .github/workflows/check.yml, which every repository calls
// from a small .github/workflows/cla.yml (templates/cla.yml).
//
// A pull request passes when every author of its commits, and its opener, has write access to the
// repository or has accepted the CLA in any Growgraph repository. Acceptances are looked up in
// three places, cheapest first: the shared list in growgraph/cla, the repository's own list, and
// the lists of the other public repositories (which the hourly harvest has not copied yet).
//
// Contributors accept as section 11 of the CLA says, by commenting SIGN_PHRASE on a pull request.
// The acceptance is recorded in the repository's own list at once, with the caller's token; the
// harvest copies it to the shared list. The result is a commit status named STATUS_CONTEXT on the
// pull request head.
//
// This script runs in the base repository's context and never checks out or executes pull
// request code.

const {
  CLA_VERSION, SIGN_PHRASE, RECHECK_PHRASE, LOCAL_BRANCH, CENTRAL, CANONICAL_CLA_URL,
  normalize, isBot, loadList, updateList,
} = require('./lib.js');

const STATUS_CONTEXT = 'cla';
const MARKER = '<!-- growgraph-cla-check -->';
const EXEMPT_ROLES = new Set(['admin', 'maintain', 'write']);

async function recordSignature(github, owner, repo, comment, pullRequest) {
  const user = comment.user;
  await updateList(
    github,
    { owner, repo, branch: LOCAL_BRANCH },
    `CLA ${CLA_VERSION}: accepted by @${user.login}`,
    (list) => {
      if (list.some((entry) => entry.id === user.id)) return null;
      return [...list, {
        login: user.login,
        id: user.id,
        cla: CLA_VERSION,
        signed_at: comment.created_at,
        pull_request: pullRequest.html_url,
        comment: comment.html_url,
        source: repo,
      }];
    },
  );
}

async function hasWriteAccess(github, owner, repo, login) {
  try {
    const { data } = await github.rest.repos.getCollaboratorPermissionLevel({
      owner, repo, username: login,
    });
    return EXEMPT_ROLES.has(data.role_name) || EXEMPT_ROLES.has(data.permission);
  } catch (error) {
    if (error.status === 404) return false;
    throw error;
  }
}

// Who must accept: commit authors with a GitHub account, plus the opener. Commits whose author
// e-mail is not linked to any GitHub account cannot be matched, so they block the check.
async function requiredSigners(github, owner, repo, pullRequest) {
  const commits = await github.paginate(github.rest.pulls.listCommits, {
    owner, repo, pull_number: pullRequest.number, per_page: 100,
  });
  const users = new Map();
  const unlinked = new Set();
  for (const commit of commits) {
    if (commit.author) {
      if (!isBot(commit.author)) users.set(commit.author.id, commit.author.login);
    } else {
      const { name, email } = commit.commit.author;
      unlinked.add(`${name} <${email}>`);
    }
  }
  if (!isBot(pullRequest.user)) users.set(pullRequest.user.id, pullRequest.user.login);
  return { users, unlinked };
}

// The shared list may be unreadable (not created yet, or a read refused); the check then goes on
// with the other lists rather than failing.
async function sharedSignatures(github, core) {
  try {
    return (await loadList(github, CENTRAL)).list;
  } catch (error) {
    core.warning(`Could not read the shared CLA list in ${CENTRAL.owner}/${CENTRAL.repo}: ${error.message}`);
    return [];
  }
}

// Acceptances recorded in other public repositories and not yet harvested. Read only when someone
// is still missing, since it costs one request per repository.
async function otherPublicSignatures(github, core, owner, repo) {
  const ids = new Set();
  const repositories = await github.paginate(github.rest.repos.listForOrg, {
    org: owner, type: 'public', per_page: 100,
  });
  for (const other of repositories) {
    if (other.name === repo || other.archived) continue;
    try {
      const { list } = await loadList(github, { owner, repo: other.name, branch: LOCAL_BRANCH });
      for (const entry of list) ids.add(entry.id);
    } catch (error) {
      core.warning(`Could not read the CLA list of ${owner}/${other.name}: ${error.message}`);
    }
  }
  return ids;
}

function commentBody(missing, unlinked) {
  if (missing.length === 0 && unlinked.length === 0) {
    return `${MARKER}\nAll contributors to this pull request have accepted the [Growgraph CLA](${CANONICAL_CLA_URL}). Thank you!`;
  }
  const lines = [
    MARKER,
    '### Contributor License Agreement',
    '',
    `Thank you for your contribution! Before we can merge it, each contributor needs to accept the [Growgraph Contributor License Agreement](${CANONICAL_CLA_URL}) once. Accepting once covers every Growgraph repository. You keep the copyright in your work, and it stays available under an open source license.`,
  ];
  if (missing.length > 0) {
    lines.push(
      '',
      `**Still to accept:** ${missing.map((login) => `@${login}`).join(', ')}`,
      '',
      'To accept, read the agreement and post this comment on this pull request:',
      '',
      '```',
      SIGN_PHRASE,
      '```',
      '',
      'If you write this as part of your job or for a client, make sure they allow it; see section 4(c) and section 11 of the agreement.',
    );
  }
  if (unlinked.length > 0) {
    lines.push(
      '',
      `**Commits we cannot match to a GitHub account:** ${unlinked.map((author) => `\`${author}\``).join(', ')}.`,
      'Add that e-mail address to your GitHub account (or amend the commits to use one that is), then push again.',
    );
  }
  lines.push('', `<sub>Comment \`${RECHECK_PHRASE}\` to run this check again.</sub>`);
  return lines.join('\n');
}

async function upsertComment(github, owner, repo, number, body, passed) {
  const comments = await github.paginate(github.rest.issues.listComments, {
    owner, repo, issue_number: number, per_page: 100,
  });
  const existing = comments.find((comment) => comment.body && comment.body.includes(MARKER));
  if (existing) {
    if (existing.body !== body) {
      await github.rest.issues.updateComment({ owner, repo, comment_id: existing.id, body });
    }
  } else if (!passed) {
    // Nobody needs telling when everyone was already covered.
    await github.rest.issues.createComment({ owner, repo, issue_number: number, body });
  }
}

async function evaluate(github, core, owner, repo, pullRequest) {
  const { users, unlinked } = await requiredSigners(github, owner, repo, pullRequest);
  const signed = new Set();
  const shared = await sharedSignatures(github, core);
  const { list: local } = await loadList(github, { owner, repo, branch: LOCAL_BRANCH });
  for (const entry of [...shared, ...local]) signed.add(entry.id);

  let candidates = [];
  for (const [id, login] of users) {
    if (signed.has(id)) continue;
    if (await hasWriteAccess(github, owner, repo, login)) continue;
    candidates.push([id, login]);
  }
  if (candidates.length > 0) {
    const elsewhere = await otherPublicSignatures(github, core, owner, repo);
    candidates = candidates.filter(([id]) => !elsewhere.has(id));
  }
  const missing = candidates.map(([, login]) => login);
  const passed = missing.length === 0 && unlinked.size === 0;
  const pending = missing.length + unlinked.size;

  await github.rest.repos.createCommitStatus({
    owner,
    repo,
    sha: pullRequest.head.sha,
    context: STATUS_CONTEXT,
    state: passed ? 'success' : 'failure',
    description: passed
      ? 'All contributors have accepted the CLA'
      : `${pending} contributor${pending === 1 ? '' : 's'} still to accept the CLA`,
    target_url: CANONICAL_CLA_URL,
  });
  await upsertComment(github, owner, repo, pullRequest.number, commentBody(missing, [...unlinked]), passed);
  return passed;
}

module.exports = async ({ github, context, core }) => {
  const { owner, repo } = context.repo;
  let pullRequest;

  if (context.eventName === 'pull_request_target') {
    pullRequest = context.payload.pull_request;
  } else if (context.eventName === 'issue_comment') {
    const { issue, comment } = context.payload;
    if (!issue.pull_request || isBot(comment.user)) return;
    const text = normalize(comment.body);
    const signing = text === normalize(SIGN_PHRASE);
    if (!signing && text !== normalize(RECHECK_PHRASE)) return;
    ({ data: pullRequest } = await github.rest.pulls.get({ owner, repo, pull_number: issue.number }));
    if (signing) {
      await recordSignature(github, owner, repo, comment, pullRequest);
      core.info(`Recorded CLA ${CLA_VERSION} acceptance by @${comment.user.login}`);
    }
  } else {
    return;
  }

  const passed = await evaluate(github, core, owner, repo, pullRequest);
  core.info(passed ? 'CLA check passed' : 'CLA check pending signatures');
};
