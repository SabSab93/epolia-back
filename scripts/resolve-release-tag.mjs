import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const number = '(?:0|[1-9][0-9]*)';
const version = `v${number}\\.${number}\\.${number}`;
const numberedFeature = new RegExp(`^test-([1-9][0-9]*)-rc(${number})$`);
const versionTag = new RegExp(`^(${version})(?:-rc(${number}))?$`);

export function identifyTag(tag) {
  // A Git tag must also fit in a single container image tag.
  assert(
    typeof tag === 'string' && tag.length <= 128 && !/\s/.test(tag),
    'Invalid release tag',
  );
  if (/^test-[a-z0-9][a-z0-9._-]*$/.test(tag)) {
    const feature = numberedFeature.exec(tag);
    if (feature) return { target: 'test', issue: feature[1], rc: feature[2] };
    return { target: 'test' };
  }
  const match = versionTag.exec(tag);
  assert(match, 'Invalid release tag');
  const [, version, rc] = match;
  return rc === undefined
    ? { target: 'prod', version }
    : { target: 'test', version, rc };
}

export function git(...args) {
  return execFileSync('git', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function checkVersionTip(version, commit) {
  const allowed = [
    'refs/remotes/origin/main',
    `refs/remotes/origin/release/${version}`,
  ];
  const tips = git(
    'for-each-ref',
    '--format=%(refname)',
    `--points-at=${commit}`,
    ...allowed,
  ).split('\n');
  assert(
    tips.some((ref) => allowed.includes(ref)),
    'Expected the tip of main or the matching release branch',
  );
}

export function resolveRelease() {
  const { GITHUB_EVENT_NAME, GITHUB_EVENT_PATH, GITHUB_REF, GITHUB_SHA } =
    process.env;
  const event = JSON.parse(readFileSync(GITHUB_EVENT_PATH, 'utf8'));
  const manual = GITHUB_EVENT_NAME === 'workflow_dispatch';
  if (manual) {
    assert(GITHUB_REF === 'refs/heads/main', 'Start the simulation from main');
  } else {
    assert(
      GITHUB_EVENT_NAME === 'push' &&
        GITHUB_REF.startsWith('refs/tags/') &&
        event.ref === GITHUB_REF &&
        event.created === true &&
        event.deleted === false &&
        event.forced === false,
      'Expected a newly created tag',
    );
  }
  const tag = manual ? event.inputs.tag : GITHUB_REF.slice('refs/tags/'.length);
  const release = identifyTag(tag);
  assert(!manual || release.target === 'prod', 'A stable tag is required');
  // An annotated tag has its own object ID. Always report the underlying commit.
  const object = git('show-ref', '--hash', '--verify', `refs/tags/${tag}`);
  const commit = git('rev-parse', '--verify', `${object}^{commit}`);
  if (!manual) {
    assert(
      [object, commit].includes(event.after) &&
        [object, commit].includes(GITHUB_SHA),
      'The tag no longer matches the push',
    );
  }

  if (release.version) {
    checkVersionTip(release.version, commit);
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

  return { tag, ...release, commit };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === '--check-name') {
    identifyTag(process.argv[3]);
    process.exit(0);
  }
  const { tag, ...release } = resolveRelease();
  const outputs = Object.entries(release)
    .map(([key, value]) => `${key}=${value}\n`)
    .join('');
  appendFileSync(process.env.GITHUB_OUTPUT, outputs);
  console.log(`${tag} → ${release.target} (${release.commit})`);
}
