---
name: release
description: Use when preparing a release or a pre-release of the packages — the order of the checks and the release tests, the documents to review, the peer-protocol version, the package version and the API documentation links, the pull request description, how a tag publishes the packages to npm and the API documentation to GitHub Pages, and the check of the published documentation.
---

# Release

What is tested before a release, and what must pass, is in
[specs/release-testing.md](../../../specs/release-testing.md). This is the
order of the work around it.

## 1. Automated checks

Run release test 1 (release-testing.md, "Automated checks"): type check,
lint, unit tests, knip, jscpd, build, typedoc, packing, and prettier on the
specs. Why knip must report nothing and how jscpd's budget is spent is in
[specs/packaging.md](../../../specs/packaging.md), "Before a release": a knip
finding is fixed by removing the code or narrowing the export, and a false
positive by a reasoned entry in `knip.jsonc`, never by ignoring the report.

## 2. The release tests

- **Part 1** is run by an AI assistant with the
  [browser-testing](../browser-testing/SKILL.md) skill. Plan for about five
  hours. A run fixes nothing: it reports its findings at the end, and stops
  at once only when core functionality is broken (release-testing.md,
  "Findings").
- **Part 2** is run by a person: other devices, networks and browsers. Give
  the person its list; the release waits for it.
- Each run adds a line to [KNOWN-ISSUES.md](../../../KNOWN-ISSUES.md),
  "Release test runs": the run, its dates, the tests that passed and the
  commits they ran on, and what was found. Each finding not fixed gets its
  entry there.

## 3. The documents

- **[CHANGELOG.md](../../../CHANGELOG.md)**: the version's section lists every
  change of the release, and each entry still matches the code.
- **[MIGRATION.md](../../../MIGRATION.md)**: every breaking change has its
  upgrade step.
- **[KNOWN-ISSUES.md](../../../KNOWN-ISSUES.md)**: no fixed issue is left in
  it, and each open one is current.
- The README, `api_documentation.md` and the `@example` blocks: release tests
  17 and 18 check them.

## 4. The peer-protocol version

Peers meet only when their `PEER_PROTOCOL_VERSION` matches. If any identity
derivation changed since the last release that shipped, the version must
differ from that release's (AGENTS.md, "The peer protocol is a contract").
Between releases a derivation may still change under one version; once a
version has shipped, it is closed.

## 5. The version in the repository

The release branch sets the version that the tag will have. For a release
`X.Y.Z` (not a pre-release):

- `"version": "X.Y.Z"` in each `packages/*/package.json`, the demo's too.
- `PACKAGE_VERSION` in `packages/p2p-media-loader-core/src/utils/version.ts`.
  It makes the start of each peer ID that the tracker sees (`-PM0501-` for
  5.1.0). The `-PM0500-` peer IDs in the tests are fixtures of a remote peer;
  do not change them.
- For a major or a minor release, the links to the API documentation:
  `docs/vX.Y` in place of the last one, in [README.md](../../../README.md) and
  [FAQ.md](../../../FAQ.md). Find them with `git grep -n "docs/v"`. They name
  the version, not `docs/latest`, because the README of an old version stays
  on npm and at its tag. A link points to a page that the tag publishes
  (step 7). A patch release keeps the links.

Do not change a mention of an earlier version that tells its history: the
entries of CHANGELOG.md and MIGRATION.md, the specs, the proposals and the
test comments.

The publish workflow writes the tag's version into the packages again
(`scripts/update-versions.js`); the repository keeps the same value, so that
`main` and npm agree.

## 6. The pull request description

The release branch's pull request has a description that summarizes the
release and points to CHANGELOG.md, MIGRATION.md, the specs and
KNOWN-ISSUES.md for the details; where the description and a file differ, the
file is right.

- No commit hashes and no exact test counts: they change with every commit.
- Update it at a milestone — a new feature, a decision, a changed release
  state, such as a release test run — or when asked, not after every commit.
- The "Verification" section says which release tests ran, on which code,
  and what has not run since.

## 7. Publishing

A tag pushed to GitHub publishes the packages to npm:
`.github/workflows/npm-publish.yml` runs on `vX.Y.Z` and on `vX.Y.Z-<pre>`,
for example `v5.0.0-alpha.4`. It takes the version from the tag and writes it
into each package and into the WebTorrent client, builds, replaces each
package's README symlink with the root README, packs and publishes. A pre-release goes under the npm tag named
by its identifier (`alpha` for `-alpha.4`); a release under `latest`.

After the packages, the workflow's job `publish_docs` publishes the API
documentation of a release, and not of a pre-release. It writes it to
`docs/vX.Y/` in the `gh-pages` branch, so a patch release replaces the
documentation of its minor version. It points the `docs/latest` symbolic link
at the highest version, and starts the workflow that deploys the branch.

Tagging and pushing publish the packages for everyone: an agent does it only
when the person asks for that release.

## 8. After the release: check the API documentation

1. The `publish_docs` job of the tag's run passed. A failure in it does not
   affect the packages on npm.
2. The run that it started, "Deploy static content to Pages", passed. Find it
   with `gh run list --branch gh-pages`.
3. `https://novage.github.io/p2p-media-loader/docs/vX.Y/`, `docs/latest/` and
   both links of step 5 load.

If `publish_docs` or the deploy failed, read the log, and run only the failed
jobs again with `gh run rerun <run-id> --failed`. This does not publish to npm
again.

A push to `gh-pages` by hand also publishes the site: an agent does it only
when the person asks for it.
