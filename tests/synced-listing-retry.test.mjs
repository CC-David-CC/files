import test from 'node:test';
import assert from 'node:assert/strict';
import {createFilesController, createSyncedListingRefresh, createAccountFolderRefresh} from '../src/controller.mjs';

const source = {name:'Plot.csv'};
const rows = {name:'Rows.csv', status:'synced', version:'one'};
const snapshot = {directory:'', entries:[rows]};
const sha256 = 'a'.repeat(64);

async function scenario({temporary = false} = {}) {
  const initial = [source, {name:'Documents',directory:true}];
  const target = {instanceId:'files-1', sessionId:temporary ? 'temporary' : 'signed'};
  const calls = [], authorization = [], started = Promise.withResolvers(), gate = Promise.withResolvers();
  let rechecks = 0, listings = 0, allowed = true;
  const files = {
    temporary, check() {},
    async list(path) {
      listings++;
      if (listings === 1) return {entries:initial};
      if (listings === 2) { started.resolve(); await gate.promise; }
      if (path === 'Documents') return {entries:[]};
      return {entries:[...initial, {name:rows.name}]};
    },
    async version(path) { assert.equal(path, source.name); return {sha256}; },
    async read(path) { assert.equal(path, source.name); return {data:new Uint8Array([3]), sha256}; }
  };
  const controller = createFilesController({...target, files, openFile() {},
    authorize(authority, request) {
      authorization.push([authority, request.sessionId, request.operation, request.directory]);
      return allowed;
    }
  });
  const execute = (operation, args) => {
    calls.push([operation, args]);
    return controller.execute({...target, operation, args}, 'ui');
  };
  const refresh = createSyncedListingRefresh(execute, () => { rechecks++; });
  const check = (mirror = snapshot) => refresh(controller.inspect(), mirror);
  await execute('list');
  return {
    controller, check, started, gate, execute, calls, authorization, revoke() { allowed = false; },
    get rechecks() { return rechecks; }, get listings() { return listings; },
    async download() {
      const item = await execute('snapshot', {path:source.name});
      const result = await execute('download', {path:item.path, expectedRevision:item.sha256});
      assert.deepEqual(result.data, new Uint8Array([3]));
    }
  };
}

for (const temporary of [false, true]) {
  test('a foreground download wins, then the missing export appears on idle in ' +
       (temporary ? 'this tab' : 'the signed account'), async () => {
    const app = await scenario({temporary});
    const interrupted = app.check();
    await app.started.promise;
    await app.download();
    app.gate.resolve();
    await interrupted;
    assert.equal(app.rechecks, 1);
    assert.equal(app.controller.inspect().entries.some(e => e.name === rows.name), false);
    await app.check();
    assert.equal(app.controller.inspect().entries.at(-1).name, rows.name);
    for (let i = 0; i < 30; i++) await app.check(structuredClone(snapshot));
    assert.deepEqual(app.calls.map(([name]) => name), ['list','list','snapshot','download','list']);
    assert.deepEqual(app.calls.at(-1), ['list', {ifIdle:true}]);
    assert.deepEqual(app.authorization.at(-1), ['ui',temporary ? 'temporary' : 'signed','list','']);
    assert.equal(app.rechecks, 1);
  });
}

test('a retry must still be authorized and a refusal does not queue another retry', async () => {
  const app = await scenario();
  const first = app.check();
  await app.started.promise;
  await app.download();
  app.gate.resolve();
  await first;
  app.revoke();
  await assert.rejects(app.check(), /denied/);
  await app.check();
  assert.equal(app.listings, 2);
  assert.equal(app.calls.length, 5);
  assert.equal(app.rechecks, 1);
});

test('navigation or disposal makes the old folder ineligible for retry', async () => {
  for (const action of ['navigate','close']) {
    const app = await scenario();
    const first = app.check();
    await app.started.promise;
    if (action === 'navigate') await app.execute('open', {path:'Documents'});
    else app.controller.dispose();
    app.gate.resolve();
    await first;
    const prior = app.calls.length;
    await app.check();
    assert.equal(app.calls.length, prior);
    assert.ok(!app.controller.inspect().entries.some(e => e.name === rows.name));
  }
});

test('a listed, withdrawn or stale mirror hint cannot trigger repeated lists', async () => {
  for (const remove of ['listed', 'pending', 'conflict', 'deleted', 'gone']) {
    const app = await scenario();
    const first = app.check();
    await app.started.promise;
    await app.download();
    app.gate.resolve();
    await first;
    if (remove === 'listed') await app.execute('list');
    const entries = remove === 'gone' ? [] : [{...rows,
      status:['pending','conflict'].includes(remove) ? remove : 'synced', deleted:remove === 'deleted'}];
    const prior = app.calls.length;
    for (let i = 0; i < 30; i++) await app.check({directory:'', entries});
    assert.equal(app.calls.length, prior);
  }
});

test('only one retry per superseded version and no retries after a stale but successful list', async () => {
  for (const status of ['superseded','listed']) {
    let rechecks = 0, calls = 0;
    const refresh = createSyncedListingRefresh(async (op, args) => {
      assert.equal(op, 'list');
      assert.deepEqual(args, {ifIdle:true});
      calls++;
      return {status};
    }, () => { rechecks++; });
    const view = {directory:'', entries:[]};
    await refresh(view, snapshot);
    await refresh({...view,busy:true}, snapshot);
    assert.equal(calls, 1);
    for (let i = 0; i < 100; i++) await refresh(view, structuredClone(snapshot));
    assert.equal(calls, status === 'superseded' ? 2 : 1);
    assert.equal(rechecks, status === 'superseded' ? 1 : 0);
    await refresh(view, {directory:'', entries:[{...rows,version:'two'}]});
    assert.equal(calls, status === 'superseded' ? 3 : 2);
  }
});

test('new hints during a slow listing coalesce and only fresh versions request another read', async () => {
  const app = await scenario();
  const first = app.check();
  await app.started.promise;
  const second = {directory:'', entries:[rows,{...rows,name:'More.csv'}]};
  for (let i = 0; i < 20; i++) await app.check(second);
  assert.equal(app.listings, 2);
  app.gate.resolve();
  await first;
  assert.equal(app.rechecks, 1);
  await app.check(second);
  await app.check(second);
  assert.equal(app.listings, 3);
});

test('failed listings stay manual, even if the mirror repeats the hint', async () => {
  const app = await scenario();
  const first = app.check();
  await app.started.promise;
  app.gate.reject(Error('unavailable'));
  await assert.rejects(first, /unavailable/);
  for (let i = 0; i < 30; i++) await app.check();
  assert.equal(app.listings, 2);
  assert.equal(app.rechecks, 0);
});

test('a confirmed server save in the current folder schedules one authorized list', async () => {
  const app = await scenario();
  const abort = new AbortController();
  const changed = createAccountFolderRefresh(app.controller, app.execute, abort.signal);
  changed('Documents');
  changed('');
  changed('');
  await app.started.promise;
  const updated = Promise.withResolvers();
  app.controller.subscribe(() => updated.resolve());
  app.gate.resolve();
  await updated.promise;
  assert.equal(app.controller.inspect().entries.at(-1).name, rows.name);
  assert.equal(app.listings, 2);
  assert.deepEqual(app.calls.at(-1), ['list', {ifIdle:true}]);
  assert.deepEqual(app.authorization.at(-1), ['ui','signed','list','']);
  abort.abort();
});

test('direct saves retry only the interrupted list after Download', async () => {
  const app = await scenario();
  const abort = new AbortController();
  const changed = createAccountFolderRefresh(app.controller, app.execute, abort.signal);
  changed('');
  await app.started.promise;
  await app.download();
  const accepted = Promise.withResolvers();
  app.controller.subscribe(() => accepted.resolve());
  app.gate.resolve();
  await accepted.promise;
  assert.equal(app.controller.inspect().entries.at(-1).name, rows.name);
  assert.equal(app.listings, 3);
  assert.equal(app.calls.filter(([name]) => name === 'download').length, 1);
  abort.abort();
});

for (const reason of ['closed', 'another folder', 'denied']) {
  test('a direct save cannot refresh a view that is ' + reason, async () => {
    const app = await scenario();
    const abort = new AbortController();
    const changed = createAccountFolderRefresh(app.controller, app.execute, abort.signal);
    if (reason === 'closed') {changed(''); abort.abort();}
    if (reason === 'another folder') changed('Documents');
    if (reason === 'denied') {app.revoke(); changed('');}
    await new Promise(resolve => setTimeout(resolve, 240));
    assert.equal(app.listings, 1);
    assert.equal(app.calls.length, reason === 'denied' ? 2 : 1);
    abort.abort();
  });
}
