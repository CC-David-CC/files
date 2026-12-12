import test from 'node:test';
import assert from 'node:assert/strict';
import {createFilesController, watchSyncedFiles} from '../src/controller.mjs';

const view = {directory:'Documents', entries:[]};
const saved = {name:'Meeting.calc.json', status:'synced', version:'1'};
const mirror = {directory:view.directory, entries:[saved]};

test('one fresh listing after a save completes, never one per notification', () => {
  const needsList = watchSyncedFiles();
  assert.equal(needsList(view, {...mirror, entries:[{...saved, status:'pending'}]}), false);
  assert.equal(needsList(view, mirror), true);
  assert.equal(needsList(view, mirror), false);
  assert.equal(needsList(view, {...mirror, entries:[{...saved,version:'2'}]}), true);
});

test('busy, closed and unrelated folders cannot trigger a listing', () => {
  const needsList = watchSyncedFiles();
  for (const change of [{busy:true},{disposed:true},{directory:'Pictures'}]) {
    assert.equal(needsList({...view,...change}, mirror), false);
  }
  assert.equal(needsList(view, mirror), true);
});

test('no refresh for a pending write, conflict, deletion or an already displayed file', () => {
  const needsList = watchSyncedFiles();
  for (const change of [{status:'pending'},{status:'conflict'},{deleted:true},{directory:true}]) {
    assert.equal(needsList(view, {...mirror,entries:[{...saved,...change}]}), false);
  }
  assert.equal(needsList({...view,entries:[saved]},mirror), false);
  assert.equal(needsList(view,mirror), false);
});

test('a new batch of files needs one listing and can be observed again after navigation', () => {
  const needsList = watchSyncedFiles();
  const added = {...mirror,entries:[saved,{...saved,name:'Second.calc.json'}]};
  assert.equal(needsList(view,added),true);
  assert.equal(needsList(view,added),false);
  assert.equal(needsList({directory:'',entries:[]},{directory:'',entries:[]}),false);
  assert.equal(needsList(view,added),true);
});

function browsing(authorize = () => true) {
  const slow = Promise.withResolvers(), started = Promise.withResolvers();
  let calls = 0;
  const files = {check() {}, list(path) {
    if (!calls++) return {entries:[{name:'Documents',directory:true}]};
    if (path === 'Documents') return {entries:[{name:'Workspace.txt'}]};
    started.resolve();
    return slow.promise;
  }};
  const target = {instanceId:'files-1', sessionId:'signed'};
  const controller = createFilesController({...target,files,authorize,openFile() {}});
  const run = (operation,args) => controller.execute({...target,operation,args},'account');
  return {controller,run,slow,started,calls:()=>calls};
}

test('opening Documents takes priority over a late home listing', async () => {
  const {controller,run,slow,started} = browsing();
  await run('list');
  const background = run('list',{ifIdle:true});
  await started.promise;
  assert.equal(controller.inspect().busy,false);
  await run('open',{path:'Documents'});
  const entered = controller.inspect();
  assert.equal(entered.directory,'Documents');
  assert.equal(entered.entries[0].path,'Documents/Workspace.txt');
  slow.resolve({entries:[{name:'Stale.txt'}]});
  assert.equal((await background).status,'superseded');
  assert.deepEqual(controller.inspect(),entered);
});

test('an extra listing checks permissions and cannot target any other directory', async () => {
  const checks = [];
  const {run,calls} = browsing((authority,request) => {
    checks.push([authority,request.sessionId,request.operation,request.path]);
    return checks.length === 1;
  });
  await run('list');
  await assert.rejects(run('list',{ifIdle:true,path:'Documents'}),/current folder/);
  await assert.rejects(run('list',{ifIdle:true}),/denied/);
  assert.deepEqual(checks,[['account','signed','list',''],['account','signed','list','']]);
  assert.equal(calls(),1);
});

test('a delayed refresh updates an idle view and preserves its previous error', async () => {
  const {controller,run,slow,started} = browsing();
  await run('list');
  await assert.rejects(run('open',{path:'Missing.txt'}),/Refresh/);
  const background = run('list',{ifIdle:true});
  await started.promise;
  slow.resolve({entries:[{name:'Meeting.calc.json'}]});
  assert.equal((await background).status,'listed');
  assert.equal(controller.inspect().entries[0].name,'Meeting.calc.json');
  assert.match(controller.inspect().error,/Refresh/);
});
