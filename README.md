# Growgraph Contributor License Agreement

Contributions to Growgraph repositories are accepted under the
[Growgraph Contributor License Agreement](CLA.md) (CLA). This repository holds the agreement, the
check that every Growgraph repository runs on its pull requests, and the shared list of
acceptances.

## Accepting the CLA

As section 11 of the agreement says, post this comment on one of your pull requests to any
Growgraph repository:

```
I have read the Growgraph CLA and I accept it.
```

You do it once: the acceptance covers every Growgraph repository. You can also sign on paper (the
form at the end of the agreement).

## How the check works

- A pull request passes when each author of its commits, and its opener, has write access to the
  repository or has accepted the CLA. The result is the `cla` commit status.
- An acceptance comment is recorded at once in the repository it was made in, on its
  `cla-signatures` branch.
- Once a day, [`harvest.yml`](.github/workflows/harvest.yml) copies the acceptances recorded in
  the public Growgraph repositories into the shared list, `signatures/cla-v1.0.json` on this
  repository's [`signatures`](https://github.com/growgraph/cla/tree/signatures) branch. Until then the check also reads the
  other public repositories' lists directly.
- Acceptances made in a private repository stay in that repository's list.
- The same job compares each repository's `CLA.md` with the one here and keeps an issue open while
  any copy differs.

Comment `recheck cla` on a pull request to run the check again.

## Adding the check to a repository

1. Copy [`templates/cla.yml`](templates/cla.yml) to `.github/workflows/cla.yml`.
2. Copy [`CLA.md`](CLA.md) to the repository root, byte for byte.
3. In a public repository, make `cla` a required status check on the default branch.

The workflow runs on `pull_request_target`, which needs an Actions policy allowing that event for
`.github/workflows/cla.yml` (set once for the organization).

## Changing the check

The check lives in [`.github/scripts/check.js`](.github/scripts/check.js) and runs through the
reusable workflow [`check.yml`](.github/workflows/check.yml). Repositories call it at the tag
`v1`, so a change reaches them only when the tag moves. Run the tests with
`node --test test/*.test.js`.

## License

The scripts and workflows are licensed under the [Apache License 2.0](LICENSE). The agreement
itself is published for contributors to read and accept.
