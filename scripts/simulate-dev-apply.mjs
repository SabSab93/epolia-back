import assert from 'node:assert/strict';
import {
  appendFileSync,
  existsSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

// Describe one request without ever reading credentials or contacting Render.
export function prepareRenderDev(source, commit, image) {
  assert(source === 'git' || source === 'image', 'Unknown Render source');
  const request = { service: 'epolia-api-dev', method: 'POST' };
  // A hook with "ref" would disable automatic deploys from main.
  if (source === 'git') {
    return { ...request, via: 'api', body: { commitId: commit } };
  }
  return {
    ...request,
    via: 'hook',
    query: new URLSearchParams({ imgURL: image }).toString(),
  };
}

export function devCandidate(plan) {
  return {
    run: plan.run,
    attempt: plan.attempt,
    runNumber: plan.runNumber,
    render: plan.render,
    tag: plan.tag,
    commit: plan.commit,
    image: plan.image,
    migrations: plan.pending,
    capabilities: plan.current.simulation.candidateCapabilities,
  };
}

// The runner is the only storage used by this rehearsal. No hosting or DB client.
export function simulateDevApply(plan) {
  const { current, image, commit, tag, pending, runNumber } = plan;
  const { simulation } = current;
  const summary = process.env.GITHUB_STEP_SUMMARY;
  const file = join(process.env.RUNNER_TEMP, 'api-dev-result.json');
  const previous = 'ghcr.io/' + plan.repo + '@' + current.digest;
  const lines = [
    '### Execute Apply — DEV (simulation only)',
    '- Original API: ' + current.version + ' / ' + previous,
  ];
  let stage = 'preflight';
  const record = (message) => lines.push('- ' + message);

  try {
    assert(simulation?.database === 'dev', 'Expected the DEV database');
    assert(
      Number.isSafeInteger(runNumber) && runNumber > 0,
      'Missing workflow run number',
    );
    assert(
      Number.isSafeInteger(current.lastRun) &&
        current.lastRun >= 0 &&
        runNumber >= current.lastRun,
      'Stale or unknown deployment order',
    );
    const candidate = devCandidate(plan);
    const repeated = existsSync(file);
    if (repeated) {
      const prior = JSON.parse(readFileSync(file, 'utf8'));
      delete prior.verified;
      assert(
        JSON.stringify(prior) === JSON.stringify(candidate),
        'Another release already used this plan',
      );
    }
    const alreadyServed = previous === image;
    assert(
      alreadyServed === (current.commit === commit),
      'Unexpected image for this commit',
    );
    assert(
      runNumber > current.lastRun || alreadyServed,
      'Conflicting deployment for this run',
    );
    record('DEV target, delivery order and client compatibility checked');

    if (alreadyServed || repeated) {
      record('Image already present. No second deployment or migration.');
    } else {
      stage = 'Render request';
      const { status, body } = simulation.render;
      assert(
        status !== 202,
        'Render deploy queued. Verify it before retrying.',
      );
      const api = plan.render.via === 'api';
      const id = api ? body?.id : body?.deploy?.id;
      assert(
        status === (api ? 201 : 200) &&
          typeof id === 'string' &&
          /^dep-[a-z0-9]+$/.test(id),
        'Render did not confirm a deployment start',
      );
      if (api && body.commit) {
        assert(body.commit.id === commit, 'Render selected another commit');
      }
      record(
        'Simulated Render start for ' +
          plan.render.service +
          '. Verification pending.',
      );

      stage = 'migration';
      for (const [name] of pending) {
        assert(
          simulation.migrations === 'ok',
          'Migration failed before deployment',
        );
        record('Simulated migration ' + name);
      }
      stage = 'deployment';
      assert(simulation.deployment === 'ok', 'Image deployment failed');
      writeFileSync(file, JSON.stringify(candidate), {
        flag: 'wx',
        mode: 0o600,
      });
      record('Simulated API deployment: ' + image);
    }

    stage = 'verification';
    assert(
      simulation.served === 'requested' || simulation.served === 'previous',
      'Missing API version',
    );
    const served =
      alreadyServed || simulation.served === 'previous'
        ? { commit: current.commit, image: previous }
        : JSON.parse(readFileSync(file, 'utf8'));
    assert(
      served.commit === commit && served.image === image,
      'Unexpected API version',
    );
    assert(simulation.health?.status === 'ok', 'GET /api/health failed');
    record('Simulated GET /api/health passed');
    if (simulation.directoryStatus !== 200) {
      const status = Number.isInteger(simulation.directoryStatus)
        ? 'HTTP ' + simulation.directoryStatus
        : 'missing status';
      const message =
        'Simulated GET /api/student-profiles failed (' + status + ')';
      record(message);
      throw new Error(message);
    }
    record('Simulated GET /api/student-profiles passed');
    assert(
      simulation.account?.id === 'demo-student' &&
        simulation.account.emailVerified === true &&
        Array.isArray(simulation.account.roles) &&
        simulation.account.roles.includes('STUDENT'),
      'GET /api/auth/me failed',
    );
    record('Simulated GET /api/auth/me passed for the fictitious account');
    // A client rehearsal can only follow a fully verified API switch.
    if (!alreadyServed) {
      writeFileSync(file, JSON.stringify({ ...candidate, verified: true }));
    }
    record('Verified simulated release ' + tag + ' at ' + commit);
    record('Result: verified. No API or database changes.');
  } catch (error) {
    record('Result: failed during ' + stage + '. No automatic rollback.');
    throw error;
  } finally {
    appendFileSync(summary, lines.join('\n') + '\n');
  }
}
