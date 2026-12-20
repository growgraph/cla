// An in-memory stand-in for the parts of Octokit the scripts use: files per repository and
// branch, branches, collaborators, pull request commits, comments, statuses and issues.

function httpError(status) {
  const error = new Error(`HTTP ${status}`);
  error.status = status;
  return error;
}

function fakeGithub({ repos = {}, collaborators = {}, commits = [], failReads = new Set() } = {}) {
  // repos: { name: { private?, fork?, archived?, branches: { branch: { path: string } } } }
  const state = { repos, comments: [], statuses: [], issues: [], writes: [] };
  const repo = (name) => {
    if (!state.repos[name]) throw httpError(404);
    return state.repos[name];
  };
  const defaultBranch = (name) => (repo(name).branches.main ? 'main' : Object.keys(repo(name).branches)[0]);

  const rest = {
    repos: {
      async getContent({ repo: name, path, ref }) {
        if (failReads.has(name)) throw httpError(403);
        const files = repo(name).branches[ref || defaultBranch(name)];
        if (!files || !(path in files)) throw httpError(404);
        return { data: { sha: `sha-${name}-${ref}-${files[path].length}`, content: Buffer.from(files[path]).toString('base64') } };
      },
      async getBranch({ repo: name, branch }) {
        if (!repo(name).branches[branch]) throw httpError(404);
        return { data: {} };
      },
      async createOrUpdateFileContents({ repo: name, branch, path, content }) {
        const files = repo(name).branches[branch];
        files[path] = Buffer.from(content, 'base64').toString('utf8');
        state.writes.push({ repo: name, branch, path });
        return { data: {} };
      },
      async getCollaboratorPermissionLevel({ username }) {
        const permission = collaborators[username];
        if (!permission) throw httpError(404);
        return { data: { permission, role_name: permission } };
      },
      async createCommitStatus(status) {
        state.statuses.push(status);
        return { data: {} };
      },
      async listForOrg({ type }) {
        return Object.entries(state.repos)
          .filter(([, r]) => type !== 'public' || !r.private)
          .map(([name, r]) => ({ name, archived: Boolean(r.archived), fork: Boolean(r.fork) }));
      },
    },
    git: {
      async createBlob({ content }) { return { data: { sha: `blob:${content}` } }; },
      async createTree({ tree }) { return { data: { sha: `tree:${JSON.stringify(tree)}` } }; },
      async createCommit({ tree }) { return { data: { sha: `commit:${tree}` } }; },
      async createRef({ repo: name, ref, sha }) {
        const tree = JSON.parse(sha.slice('commit:tree:'.length));
        const files = {};
        for (const item of tree) files[item.path] = Buffer.from(item.sha.slice('blob:'.length), 'base64').toString('utf8');
        repo(name).branches[ref.replace('refs/heads/', '')] = files;
        return { data: {} };
      },
    },
    pulls: {
      async listCommits() { return commits; },
      async get({ pull_number }) { return { data: state.pullRequests[pull_number] }; },
    },
    issues: {
      async listComments({ issue_number }) { return state.comments.filter((c) => c.issue_number === issue_number); },
      async createComment({ issue_number, body }) {
        state.comments.push({ id: state.comments.length + 1, issue_number, body });
        return { data: {} };
      },
      async updateComment({ comment_id, body }) {
        state.comments.find((c) => c.id === comment_id).body = body;
        return { data: {} };
      },
      async listForRepo({ state: wanted }) { return state.issues.filter((i) => i.state === wanted); },
      async create({ title, body }) {
        state.issues.push({ number: state.issues.length + 1, title, body, state: 'open' });
        return { data: {} };
      },
      async update({ issue_number, body, state: newState }) {
        const issue = state.issues.find((i) => i.number === issue_number);
        if (body !== undefined) issue.body = body;
        if (newState !== undefined) issue.state = newState;
        return { data: {} };
      },
    },
  };
  const github = {
    rest,
    async paginate(method, params) { return method(params); },
  };
  state.pullRequests = {};
  return { github, state };
}

function fakeCore() {
  const log = { info: [], warning: [] };
  return { log, info: (m) => log.info.push(m), warning: (m) => log.warning.push(m) };
}

module.exports = { fakeGithub, fakeCore };
