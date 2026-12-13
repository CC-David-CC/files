import test from 'node:test';
import assert from 'node:assert/strict';
import {createDeviceStatusReader, describeDeviceStatus, inspectDeviceStatus, unavailableStatus} from '../src/device-status.mjs';

const checked = {pending:0, conflicts:0, lastSynced:Date.now() - 60000, error:null};

test('no completed scan, a historical check and pending saves have distinct labels', () => {
  assert.match(describeDeviceStatus(null).label, /Checking/);
  assert.match(describeDeviceStatus({...checked, lastSynced:null}).label, /No completed/);
  const state = describeDeviceStatus(checked);
  assert.match(state.label, /^Checked /);
  assert.equal(state.message, '');
  assert.doesNotMatch(state.label, /saved|synced|safe/i);
  const pending = describeDeviceStatus({...checked, pending:3, conflicts:2}, [
    {name:'New.txt',status:'pending'}, {name:'Old.txt',status:'synced'},
    {name:'Removed',status:'pending',deleted:true}, {name:'Sketch.png',status:'conflict'},
    {name:'Exports',directory:true,status:'pending'}
  ]);
  assert.equal(pending.label, '3 pending · 2 conflicts');
  assert.deepEqual(pending.names, ['New.txt', 'Exports']);
  assert.match(pending.message, /device.*browser open.*account copy/);
  assert.match(pending.message, /review conflicts/);
});

test('visible pending rows and conflicts still warn while totals lag', () => {
  const view = describeDeviceStatus(checked, [
    {name:'Later', status:'pending'}, {name:'Deleted', status:'conflict',deleted:true}
  ]);
  assert.equal(view.label, '1 pending · 1 conflict');
  assert.deepEqual(view.names, ['Later']);
  assert.doesNotMatch(view.message, /affected folders/);
});

test('status and advice expose categories only, with steps for recovery', async () => {
  const secrets = {path:'/private', verification:{secret:'secret'}};
  for (const [error, category, advice] of [
    ['Could not sync /private: Failed to fetch', 'connection', /Reconnect/],
    ['Could not sync /private: QuotaExceededError', 'capacity', /available space/],
    ['Too many requests for /private', 'busy', /Wait/],
    ['Could not sync /offline.txt: Permission denied', 'failed', /failed/],
    ['Unrecognized /private reason', 'failed', /failed/],
    [{message:'secret'}, 'failed', /failed/]
  ]) {
    const files = {status:() => ({...checked, ...secrets, error})};
    const info = await inspectDeviceStatus({}, () => files, () => {});
    assert.deepEqual(info, {...checked, error:category});
    const view = describeDeviceStatus(info);
    assert.doesNotMatch(JSON.stringify(view), /private|secret|Permission/);
    assert.match(view.message, advice);
    assert.match(view.message, /Refresh/);
    assert.doesNotMatch(view.label, /Checked/);
  }
});

test('unreadable indexes or malformed counts never look like a healthy zero', async () => {
  for (const status of [null, {...checked, temporary:true}, {...checked, pending:-1},
    {...checked, conflicts:2.5}, {...checked, conflicts:NaN}]) {
    const files = {status:() => status};
    assert.deepEqual(await inspectDeviceStatus({}, () => files, () => {}), unavailableStatus());
  }
  const files = {status() { throw Error('secret'); }};
  const result = await inspectDeviceStatus({}, () => files, () => {});
  assert.deepEqual(result, unavailableStatus());
  assert.match(describeDeviceStatus(result).message, /Refresh/);
  files.status = () => ({...checked, lastSynced:Date.now() + 600000});
  assert.equal((await inspectDeviceStatus({}, () => files, () => {})).lastSynced, null);
});

test('inspect-sync has no path arguments, cannot open a context and ignores temporary mirrors', async () => {
  let calls = 0;
  const files = {status() { calls++; return checked; }};
  for (const args of [null, [], 4, {path:'other'}, {sync:true}]) {
    await assert.rejects(inspectDeviceStatus(args, () => files, () => {}), /no arguments/);
  }
  for (const current of [null, {...files, temporary:true}, {...files, ephemeral:true}]) {
    await assert.rejects(inspectDeviceStatus({}, () => current, () => {}), /unavailable/);
  }
  await assert.rejects(inspectDeviceStatus({}, () => files, () => { throw Error('Busy'); }), /Busy/);
  assert.equal(calls, 0);
});

test('inspect-sync rejects late results after close or mirror replacement', async () => {
  for (const reason of ['close','replace']) {
    const gate = Promise.withResolvers();
    let current = {status:() => gate.promise}, active = true;
    const result = inspectDeviceStatus({}, () => current, () => { if (!active) throw Error('Closed'); });
    if (reason === 'close') active = false;
    else current = {};
    gate.resolve(checked);
    await assert.rejects(result, /Closed|changed/);
  }
});

test('bursts trigger a single follow-up, with errors and recovery read from status only', async () => {
  const gate = Promise.withResolvers(), shown = [], calls = [];
  const files = {
    status() {
      calls.push('status');
      if (calls.length === 1) return gate.promise;
      if (calls.length === 2) return {...checked, pending:1};
      if (calls.length === 3) throw Error('private');
      return checked;
    },
    sync() { calls.push('sync'); }, list() { calls.push('list'); }
  };
  const read = createDeviceStatusReader(files, () => true, info => shown.push(info));
  const first = read();
  for (let i = 0; i < 30; i++) await read();
  gate.resolve(checked);
  await first;
  assert.deepEqual(shown, [{...checked, pending:1}]);
  await read();
  await read();
  assert.deepEqual(shown.slice(1), [unavailableStatus(), checked]);
  assert.deepEqual(calls, Array(4).fill('status'));
});

test('a closed view discards late results and queued work', async () => {
  const gate = Promise.withResolvers(), shown = [];
  let active = true, calls = 0;
  const read = createDeviceStatusReader({status() { calls++; return gate.promise; }}, () => active, info => shown.push(info));
  const first = read();
  await read();
  active = false;
  gate.resolve(checked);
  await first;
  await read();
  assert.equal(calls, 1);
  assert.deepEqual(shown, []);
});
