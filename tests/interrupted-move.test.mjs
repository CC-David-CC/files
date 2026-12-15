import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createFilesController} from '../src/controller.mjs';

const sha = 'b'.repeat(64);
const args = {path:'Minutes.txt', destination:'Documents/Minutes.txt', expectedRevision:sha};
function trial(commit, occupied = false) {
  const log = [], contents = new Map([['', true], ['Documents', occupied]]);
  const failure = Object.assign(Error('Connection interrupted'), {outcome:'unknown'});
  let denied = false, unavailable = false;
  const files = {
    check() {},
    async list(folder) {
      log.push(['read', folder]);
      if (unavailable && folder === 'Documents') throw Error('unavailable');
      return {entries:contents.get(folder) ? [{name:'Minutes.txt', directory:false, sha256:sha}] : []};
    },
    async rename(source, destination) {
      log.push(['write', source, destination]);
      if (commit) { contents.set('', false); contents.set('Documents', true); }
      throw failure;
    }
  };
  const ids = {instanceId:'files', sessionId:'test'};
  const controller = createFilesController({...ids, files, openFile() {},
    authorize(_, target) {
      log.push(['grant', target.operation, target.path]);
      return !(denied && target.path === 'Documents');
    }});
  const run = (operation, args = {}) => controller.execute({...ids, operation, args}, {});
  async function interrupt() {
    await run('list');
    await assert.rejects(run('move', args), e => e === failure);
  }
  return {controller, log, run, interrupt, deny(){denied = true;}, disconnect(){unavailable = true;}};
}
for (const [commit, occupied] of [[false,false],[true,false],[false,true]]) {
  test('lost reply, stored move '+commit+', occupied '+occupied, async () => {
    const {controller, log, run, interrupt} = trial(commit, occupied);
    await interrupt();
    assert.match(controller.inspect().error, /Check locations/);
    await run('list');
    assert.equal(controller.inspect().recovery.pending, true);
    const result = await run('check-locations');
    assert.equal(result.outcome, 'unknown');
    assert.deepEqual(result.locations, [
      {path:args.path, present:!commit}, {path:args.destination, present:commit || occupied}
    ]);
    assert.equal(controller.inspect().entries.length, commit ? 0 : 1);
    assert.equal(log.filter(([op]) => op === 'write').length, 1);
    assert.deepEqual(log.slice(-4), [['grant','list',''],['grant','list','Documents'],['read',''],['read','Documents']]);
    assert.doesNotMatch(JSON.stringify(result), /committed|success|moved/i);
  });
}
test('permission revoked before checking either location', async () => {
  const t = trial(true);
  await t.interrupt();
  t.deny();
  const start = t.log.length;
  await assert.rejects(t.run('check-locations'), /denied/);
  assert.equal(t.log.slice(start).some(([op]) => op !== 'grant'), false);
  assert.doesNotMatch(JSON.stringify(t.controller.inspect().recovery), /Minutes|Documents/);
});
test('read failure keeps the last listing and never replays a write', async () => {
  const t = trial(true);
  await t.interrupt();
  t.disconnect();
  await assert.rejects(t.run('check-locations'), /unavailable/);
  assert.equal(t.controller.inspect().entries.length, 1);
  assert.equal(t.controller.inspect().recovery.pending, true);
  assert.equal(t.log.filter(([op]) => op === 'write').length, 1);
});
test('the check cannot be redirected, repeated after dismissal or used to retry a write', async () => {
  const t = trial(false);
  await assert.rejects(t.run('check-locations'), /interrupted/);
  await t.interrupt();
  await assert.rejects(t.run('check-locations', {path:'Private'}), /interrupted/);
  await assert.rejects(t.run('move', args), /dismiss/);
  assert.equal(t.log.filter(([op]) => op === 'write').length, 1);
  t.controller.dismissRecovery();
  assert.equal(t.controller.inspect().recovery, undefined);
  await assert.rejects(t.run('check-locations'), /interrupted/);
});
test('a rename in one folder checks the listing only once', async () => {
  const t = trial(false);
  await t.run('list');
  await assert.rejects(t.run('rename', {path:args.path, name:'Notes.txt', expectedRevision:sha}), /interrupted/);
  t.log.length = 0;
  const result = await t.run('check-locations');
  assert.deepEqual(t.log, [['grant','list',''],['read','']]);
  assert.deepEqual(result.locations, [{path:args.path,present:true},{path:'Notes.txt',present:false}]);
  t.controller.dispose();
  assert.equal(t.controller.inspect().recovery, undefined);
});
test('loss of permission clears previously visible locations without another read', async () => {
  const t = trial(true);
  await t.interrupt();
  await t.run('check-locations');
  t.deny();
  const start = t.log.length;
  await assert.rejects(t.run('check-locations'), /denied/);
  assert.equal(t.log.slice(start).some(([op]) => op !== 'grant'), false);
  assert.equal(t.controller.inspect().recovery.locations, null);
});
