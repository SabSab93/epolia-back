import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const cwd = mkdtempSync(join(tmpdir(), 'epolia-image-'));
const output = join(cwd, 'output');
const digest = `sha256:${'b'.repeat(64)}`;
const script = resolve('scripts/publish-api-image.sh');
const env = {
  PATH: `${cwd}:${process.env.PATH}`,
  HOME: cwd,
  GIT_CONFIG_NOSYSTEM: '1',
};

function git(...args: string[]) {
  return execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
}

// Exercise the real Git archive with a local Docker stand-in. No registry login.
beforeAll(() => {
  git('init', '-q', '--initial-branch=main');
  writeFileSync(join(cwd, 'Dockerfile'), 'FROM scratch');
  git('add', 'Dockerfile');
  git(
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '-qm',
    'API',
  );
  writeFileSync(join(cwd, 'Dockerfile'), 'uncommitted');
  writeFileSync(
    join(cwd, 'docker'),
    `#!/bin/bash
set -eu
echo "$*" >> calls
case "$*" in
  *"inspect"*".Manifest"*":sha-"*)
    if [[ -n "$ERROR" ]]; then echo "$ERROR" >&2; exit 1; fi
    if [[ ! -s image ]]; then echo "ERROR: $6: not found" >&2; exit 1; fi
    cat image ;;
  "buildx build "*)
    test "$(tar -xOf - Dockerfile)" = 'FROM scratch'
    while [[ "$1" != "--metadata-file" ]]; do shift; done
    echo '{"containerimage.digest":"${digest}"}' > "$2"
    echo '{"digest":"${digest}"}' > image ;;
  *"inspect"*".Manifest"*)
    if [[ ! -s candidate ]]; then echo "ERROR: $6: not found" >&2; exit 1; fi
    cat candidate ;;
  *"inspect"*".Image"*)
    echo '{"os":"linux","architecture":"amd64","config":{"Labels":{
      "org.opencontainers.image.source":"https://github.com/Test/api",
      "org.opencontainers.image.revision":"'"$REVISION"'"
    }}}' ;;
  "buildx imagetools create --prefer-index=false --tag registry/api:$GITHUB_REF_NAME registry/api@${digest}")
    echo '{"digest":"${digest}"}' > candidate ;;
  *) exit 2 ;;
esac
`,
    { mode: 0o755 },
  );
});

afterAll(() => rmSync(cwd, { recursive: true, force: true }));

function run(
  tag: string,
  { candidate = '', revision = '', error = '', missing = false } = {},
) {
  const commit = git('rev-parse', 'HEAD');
  writeFileSync(join(cwd, 'image'), missing ? '' : JSON.stringify({ digest }));
  writeFileSync(
    join(cwd, 'candidate'),
    candidate ? JSON.stringify({ digest: candidate }) : '',
  );
  writeFileSync(join(cwd, 'calls'), '');
  writeFileSync(output, '');
  const result = spawnSync('bash', [script, 'registry/api'], {
    cwd,
    env: {
      ...env,
      COMMIT: commit,
      REVISION: revision || commit,
      ERROR: error,
      GITHUB_REPOSITORY: 'Test/api',
      GITHUB_SERVER_URL: 'https://github.com',
      GITHUB_REF_NAME: tag,
      GITHUB_OUTPUT: output,
      GITHUB_STEP_SUMMARY: join(cwd, 'summary'),
    },
  });
  return {
    status: result.status,
    outputs: readFileSync(output, 'utf8'),
    calls: readFileSync(join(cwd, 'calls'), 'utf8'),
  };
}

it.each([
  'test-photo',
  'test-connexion-rc2',
  'test-222-rc1',
  'v2.3.4-rc0',
  'v2.3.4',
])(
  'builds only the missing image for %s and reuses the digest on retry',
  (tag) => {
    const expected = `image=registry/api@${digest}\ndigest=${digest}\n`;
    const first = run(tag, { missing: true });
    expect(first).toMatchObject({ status: 0, outputs: expected });
    expect(first.calls).toContain('buildx build --platform linux/amd64');
    const reuse = run(tag);
    expect(reuse).toMatchObject({ status: 0, outputs: expected });
    expect(reuse.calls).not.toContain('buildx build');
    expect(reuse.calls).toContain('imagetools create --prefer-index=false');
    const retry = run(tag, { candidate: digest });
    expect(retry).toMatchObject({ status: 0, outputs: expected });
    expect(retry.calls).not.toMatch(/create|buildx build/);
  },
);

it.each([
  [
    'different candidate',
    'test-222-rc0',
    { candidate: `sha256:${'c'.repeat(64)}` },
  ],
  ['orphaned candidate', 'v2.3.4-rc1', { candidate: digest, missing: true }],
  ['incorrect revision', 'v1.0.0', { revision: 'd'.repeat(40) }],
  ['registry error', 'test-222-rc0', { error: 'access denied' }],
  ['empty test name', 'test-', {}],
  ['uppercase test tag', 'test-Photo', {}],
  ['untagged feature', 'feature-photo', {}],
  ['old DEV tag', 'dev-222-rc0', {}],
  ['old PP tag', 'pp-v1.0.0-rc0', {}],
  ['invalid candidate number', 'v1.0.0-rc01', {}],
] as const)('does not publish on %s', (_, tag, options) => {
  const result = run(tag, options);
  expect(result).toMatchObject({ status: 1, outputs: '' });
  expect(result.calls).not.toMatch(/create|buildx build/);
});
