// Hourly job of growgraph/cla, run by .github/workflows/harvest.yml.
//
// 1. Copies the acceptances recorded in every public Growgraph repository (its `cla-signatures`
//    branch) into the shared list on this repository's `signatures` branch, so an acceptance made
//    in one repository is honoured in all of them. Private repositories cannot be read with this
//    repository's token, so their acceptances stay local.
// 2. Compares every public repository's CLA.md with the canonical one here, and keeps one open
//    issue listing the copies that differ or are missing (closed when there are none).

const fs = require('node:fs');
const { CLA_VERSION, LOCAL_BRANCH, CENTRAL, loadList, updateList, mergeSignatures } = require('./lib.js');

const DRIFT_MARKER = '<!-- growgraph-cla-drift -->';
const DRIFT_TITLE = 'CLA.md copies differ from the canonical text';

async function publicRepositories(github, owner) {
  const repositories = await github.paginate(github.rest.repos.listForOrg, {
    org: owner, type: 'public', per_page: 100,
  });
  return repositories.filter((repository) => !repository.archived && !repository.fork);
}

async function readFile(github, owner, repo, path) {
  try {
    const { data } = await github.rest.repos.getContent({ owner, repo, path });
    return Buffer.from(data.content, 'base64');
  } catch (error) {
    if (error.status === 404) return null;
    throw error;
  }
}

async function harvestSignatures(github, core, repositories) {
  const lists = [];
  for (const repository of repositories) {
    const { list } = await loadList(github, { owner: CENTRAL.owner, repo: repository.name, branch: LOCAL_BRANCH });
    if (list.length > 0) lists.push({ list, source: repository.name });
  }
  const changed = await updateList(github, CENTRAL, `CLA ${CLA_VERSION}: harvest acceptances`, (shared) => {
    const merged = mergeSignatures([{ list: shared, source: undefined }, ...lists]);
    return JSON.stringify(merged) === JSON.stringify(shared) ? null : merged;
  });
  core.info(changed ? 'Shared CLA list updated' : 'Shared CLA list already up to date');
}

// Repositories that run the check must carry a byte-identical CLA.md; others are not reported.
async function findDrift(github, repositories, canonical) {
  const drift = [];
  for (const repository of repositories) {
    if (repository.name === CENTRAL.repo) continue;
    const workflow = await readFile(github, CENTRAL.owner, repository.name, '.github/workflows/cla.yml');
    if (workflow === null) continue;
    const copy = await readFile(github, CENTRAL.owner, repository.name, 'CLA.md');
    if (copy === null) drift.push({ repo: repository.name, problem: 'missing' });
    else if (!copy.equals(canonical)) drift.push({ repo: repository.name, problem: 'differs' });
  }
  return drift;
}

function driftBody(drift) {
  const lines = [
    DRIFT_MARKER,
    'These repositories run the CLA check but their `CLA.md` is not byte-identical to the canonical [`CLA.md`](https://github.com/growgraph/cla/blob/main/CLA.md). Copy the canonical file into each:',
    '',
  ];
  for (const { repo, problem } of drift) {
    lines.push(`- [${repo}](https://github.com/${CENTRAL.owner}/${repo}): ${problem === 'missing' ? 'no `CLA.md`' : '`CLA.md` differs'}`);
  }
  lines.push('', '<sub>Updated by the hourly harvest; closed when every copy matches.</sub>');
  return lines.join('\n');
}

async function reportDrift(github, core, drift) {
  const { owner, repo } = CENTRAL;
  const open = await github.paginate(github.rest.issues.listForRepo, { owner, repo, state: 'open', per_page: 100 });
  const existing = open.find((issue) => !issue.pull_request && issue.body && issue.body.includes(DRIFT_MARKER));
  if (drift.length === 0) {
    if (existing) {
      await github.rest.issues.createComment({ owner, repo, issue_number: existing.number, body: 'Every copy matches the canonical `CLA.md` again.' });
      await github.rest.issues.update({ owner, repo, issue_number: existing.number, state: 'closed' });
    }
    core.info('Every CLA.md copy matches');
    return;
  }
  const body = driftBody(drift);
  if (!existing) {
    await github.rest.issues.create({ owner, repo, title: DRIFT_TITLE, body });
  } else if (existing.body !== body) {
    await github.rest.issues.update({ owner, repo, issue_number: existing.number, body });
  }
  core.warning(`${drift.length} CLA.md cop${drift.length === 1 ? 'y' : 'ies'} out of date`);
}

module.exports = async ({ github, core }) => {
  const repositories = await publicRepositories(github, CENTRAL.owner);
  await harvestSignatures(github, core, repositories);
  const canonical = fs.readFileSync('CLA.md');
  await reportDrift(github, core, await findDrift(github, repositories, canonical));
};
module.exports.driftBody = driftBody;
