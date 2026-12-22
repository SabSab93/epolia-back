import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';

const number = '(?:0|[1-9][0-9]*)';
const version = `v${number}\\.${number}\\.${number}`;
const dev = new RegExp(`^dev-([1-9][0-9]*)-rc(${number})$`);
const pp = new RegExp(`^pp-(${version})-rc(${number})$`);
const prod = new RegExp(`^${version}$`);

function identify(tag) {
  const feature = dev.exec(tag);
  if (feature) return { target: 'dev', issue: feature[1], rc: feature[2] };
  const candidate = pp.exec(tag);
  if (candidate)
    return { target: 'pp', version: candidate[1], rc: candidate[2] };
  assert(prod.test(tag), 'Invalid release tag');
  return { target: 'prod', version: tag };
}

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8' }).trim();
}

function checkRelease(version, commit) {
  const branch = `refs/remotes/origin/release/${version}`;
  const refs = git(
    'for-each-ref',
    '--format=%(refname)',
    `--points-at=${commit}`,
    branch,
    `refs/tags/pp-${version}-rc*`,
  ).split('\n');
  assert(refs.includes(branch), 'Expected the release branch tip');
  assert(
    refs.some(
      (ref) => pp.exec(ref.slice('refs/tags/'.length))?.[1] === version,
    ),
    'Missing PP tag for this version and commit',
  );
}

const {
  GITHUB_EVENT_NAME,
  GITHUB_EVENT_PATH,
  GITHUB_REF,
  GITHUB_SHA,
  GITHUB_OUTPUT,
} = process.env;
const event = JSON.parse(readFileSync(GITHUB_EVENT_PATH, 'utf8'));
assert(
  GITHUB_EVENT_NAME === 'push' &&
    GITHUB_REF.startsWith('refs/tags/') &&
    event.ref === GITHUB_REF &&
    event.created === true &&
    event.deleted === false &&
    event.forced === false,
  'Expected a newly created tag',
);

const tag = GITHUB_REF.slice('refs/tags/'.length);
const release = identify(tag);
// An annotated tag has its own object ID. Always report the underlying commit.
const object = git('show-ref', '--hash', '--verify', GITHUB_REF);
const commit = git('rev-parse', '--verify', `${object}^{commit}`);
assert(
  [object, commit].includes(event.after) &&
    [object, commit].includes(GITHUB_SHA),
  'The tag no longer matches the push',
);

if (release.target === 'prod') {
  checkRelease(release.version, commit);
} else {
  assert(
    git(
      'for-each-ref',
      '--count=1',
      `--contains=${commit}`,
      'refs/remotes/origin',
    ),
    'The commit must belong to a branch in this repository',
  );
}

const outputs = Object.entries({ ...release, commit })
  .map(([key, value]) => `${key}=${value}\n`)
  .join('');
appendFileSync(GITHUB_OUTPUT, outputs);
console.log(`${tag} → ${release.target} (${commit})`);
