import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  checkResourceLimits,
  evaluateResourceLimits,
  parseCgroupControllers,
  resourceLimitsHint,
} from '../../src/lib/resource-limits.js';
import type { CheckResult } from '../../src/lib/checks.js';

const podman: CheckResult = {
  name: 'container-runtime', status: 'pass', detail: 'podman v5.7.1', engine: { name: 'podman', version: '5.7.1' },
};

describe('parseCgroupControllers', () => {
  it('reads the list Podman prints', () => {
    assert.deepEqual(parseCgroupControllers('[cpu io memory pids]\r\n'), ['cpu', 'io', 'memory', 'pids']);
  });
  it('keeps an empty list as an answer', () => {
    assert.deepEqual(parseCgroupControllers('[]'), []);
  });
  it('is null for anything that is not a list', () => {
    for (const raw of [null, '', '<no value>', 'host: podman 5.3.1', 'Error: cannot connect']) {
      assert.equal(parseCgroupControllers(raw), null, String(raw));
    }
  });
});

describe('evaluateResourceLimits', () => {
  it('passes when memory, cpu and pids are all there', () => {
    assert.equal(evaluateResourceLimits(['cpu', 'io', 'memory', 'pids']).status, 'pass');
  });
  it('fails without the memory controller, whatever else is there', () => {
    for (const controllers of [[], ['cpu', 'pids']]) {
      const r = evaluateResourceLimits(controllers);
      assert.equal(r.status, 'fail');
      assert.match(r.detail, /DevBoxes cannot start.*memory limits/);
    }
  });
  it('only warns when cpu or pids is missing, and names it', () => {
    const r = evaluateResourceLimits(['memory', 'pids']);
    assert.equal(r.status, 'warn');
    assert.match(r.detail, /missing cgroup controllers: cpu\)/);
  });
  it('is unknown, not a failure, when the answer could not be read', () => {
    const r = evaluateResourceLimits(null);
    assert.equal(r.status, 'warn');
    assert.match(r.detail, /unknown/);
  });
});

describe('checkResourceLimits', () => {
  it('says nothing, and probes nothing, for Docker or an engine that is not running', () => {
    const probe = () => { throw new Error('must not probe'); };
    assert.equal(checkResourceLimits({ ...podman, engine: { name: 'docker', version: '27.0.0' } }, probe), null);
    assert.equal(checkResourceLimits({ ...podman, status: 'fail' }, probe), null);
    assert.equal(checkResourceLimits({ ...podman, engine: undefined }, probe), null);
  });
  it('grades what a running Podman reports', () => {
    assert.equal(checkResourceLimits(podman, () => [])?.status, 'fail');
    assert.equal(checkResourceLimits(podman, () => ['cpu', 'memory', 'pids'])?.status, 'pass');
  });
});

describe('resourceLimitsHint', () => {
  it('never tells anyone to remove or reset a machine', () => {
    for (const platform of ['win32', 'darwin', 'linux'] as const) {
      assert.doesNotMatch(resourceLimitsHint(platform), /machine (rm|reset)|system (reset|prune)/, platform);
    }
  });
  it('adds a new machine beside the old one on Windows and macOS', () => {
    for (const platform of ['win32', 'darwin'] as const) {
      assert.match(resourceLimitsHint(platform), /machine init clustercode[\s\S]*connection default clustercode/);
    }
  });
});
