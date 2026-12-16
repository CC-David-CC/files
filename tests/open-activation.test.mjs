import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createFilesController} from '../src/controller.mjs';
const sha256 = 'a'.repeat(64);
const acceptedRevision = '11111111-1111-1111-1111-111111111111.42';
const data = new TextEncoder().encode('synthetic');

function fixture({activate = () => false, open = () => {}, allowed = true,
                  name = 'note.txt', version = {sha256}, contents = {data,sha256}} = {}) {
  const calls = [];
  const controller = createFilesController({instanceId:'files-1',sessionId:'session-1',authorize:()=>allowed,
    activateFile: value => {calls.push(['activate',value]);return activate(value);},
    openFile: value => {calls.push(['open',value]);return open(value);},
    files:{check(){},async list(){return {entries:[{name,directory:false},{name:'folder',directory:true}]};},
      async version(path){calls.push(['version',path]);return version;},
      async read(path){calls.push(['read',path]);return contents;}}});
  const run=(operation,args={})=>controller.execute({instanceId:'files-1',sessionId:'session-1',operation,args},{});
  return {controller,run,calls};
}
test('an existing file is activated through the authorized open operation without reading server bytes',async()=>{
  const f=fixture({activate:()=>true});await f.run('list');
  assert.deepEqual(await f.run('open',{path:'note.txt'}),{status:'activated',path:'note.txt'});
  assert.equal(f.calls.length,1);assert.deepEqual(f.calls[0],['activate',{path:'note.txt',name:'note.txt',sessionId:'session-1',sourceInstanceId:'files-1'}]);
});
test('a new file uses the real read and exact host-open revision after activation misses',async()=>{
  const f=fixture();await f.run('list');const result=await f.run('open',{path:'note.txt'});
  assert.equal(result.status,'opened');assert.equal(result.sha256,'a'.repeat(64));assert.deepEqual(f.calls.map(x=>x[0]),['activate','read','open']);
  assert.equal(f.calls[2][1].sha256,'a'.repeat(64));
});
test('a host race that activates after the read does not claim a newly loaded document revision',async()=>{
  const f=fixture({open:()=>({status:'activated'})});await f.run('list');
  assert.deepEqual(await f.run('open',{path:'note.txt'}),{status:'activated',path:'note.txt'});
});
test('denied or unknown file targets cannot trigger activation, and folders retain navigation semantics',async()=>{
  const f=fixture();await f.run('list');await assert.rejects(f.run('open',{path:'missing.txt'}),/Refresh and select/);assert.equal(f.calls.length,0);
  await f.run('open',{path:'folder'});assert.equal(f.calls.length,0);
  const denied=fixture({allowed:false});await assert.rejects(denied.run('open',{path:'note.txt'}),/denied/);assert.equal(denied.calls.length,0);
});
test('an ambiguous activation acknowledgement is refused before any file transfer',async()=>{
  const f=fixture({activate:()=>({window:'wrong contract'})});await f.run('list');await assert.rejects(f.run('open',{path:'note.txt'}),/boolean/);assert.equal(f.calls.length,1);
});


test('Open With bypasses the default window and forwards only the verified selection',async()=>{
  const f=fixture({activate:()=>true});await f.run('list');
  const revision='a'.repeat(64);
  assert.equal((await f.run('open',{path:'note.txt',openWith:'spreadsheet',expectedRevision:revision})).status,'opened');
  assert.deepEqual(f.calls.map(x=>x[0]),['read','open']);
  assert.equal(f.calls[1][1].openWith,'spreadsheet');
  assert.equal(f.calls[1][1].sha256,revision);
});

test('Open With refuses an intervening file change before opening or activating any app',async()=>{
  const f=fixture({activate:()=>true});await f.run('list');
  await assert.rejects(f.run('open',{path:'note.txt',openWith:'spreadsheet',expectedRevision:'b'.repeat(64)}),/changed/);
  assert.deepEqual(f.calls,[['read','note.txt']]);
});


test('a reviewed default open checks the revision before activating the existing editor and does not read bytes',async()=>{
  const f=fixture({activate:()=>true,version:{sha256,acceptedRevision}});await f.run('list');
  const result=await f.run('open',{path:'note.txt',expectedRevision:sha256,acceptedRevision});
  assert.deepEqual(result,{status:'activated',path:'note.txt'});
  assert.deepEqual(f.calls,[
    ['version','note.txt'],
    ['activate',{path:'note.txt',name:'note.txt',sessionId:'session-1',sourceInstanceId:'files-1'}]
  ]);
});

test('a reviewed open forwards exact bytes and document identity to the default WebOS routing path',async()=>{
  const name='Round One.game.json';
  const f=fixture({name,version:{sha256,acceptedRevision},contents:{data,sha256,acceptedRevision}});
  await f.run('list');
  const result=await f.run('open',{path:name,expectedRevision:sha256,acceptedRevision});
  assert.deepEqual(result,{status:'opened',path:name,sha256});
  assert.deepEqual(f.calls.map(call=>call[0]),['version','activate','read','open']);
  assert.deepEqual(f.calls.at(-1)[1],{path:name,name,sha256,acceptedRevision,data,
    sessionId:'session-1',sourceInstanceId:'files-1'});
});

test('a new accepted revision prevents even activating an existing editor despite unchanged bytes',async()=>{
  const f=fixture({activate:()=>true,version:{sha256,acceptedRevision:acceptedRevision.replace(/42$/,'43')}});
  await f.run('list');
  await assert.rejects(f.run('open',{path:'note.txt',expectedRevision:sha256,acceptedRevision}),/changed/);
  assert.deepEqual(f.calls,[['version','note.txt']]);
});

test('a change while the default route prepares the file cannot open a different revision',async()=>{
  const f=fixture({version:{sha256,acceptedRevision},contents:{data,sha256:'b'.repeat(64),acceptedRevision}});
  await f.run('list');
  await assert.rejects(f.run('open',{path:'note.txt',expectedRevision:sha256,acceptedRevision}),/changed/);
  assert.deepEqual(f.calls.map(call=>call[0]),['version','activate','read']);
});

test('an invalid reviewed target cannot activate or read a file',async()=>{
  const f=fixture();await f.run('list');
  await assert.rejects(f.run('open',{path:'folder',expectedRevision:sha256}),/exact revision/);
  await assert.rejects(f.run('open',{path:'note.txt',acceptedRevision}),/exact revision/);
  assert.deepEqual(f.calls,[]);
});

test('review signal reaches callbacks and revocation during read prevents launch',async()=>{
  const controller=new AbortController(),signal=controller.signal;
  let release;
  const f=fixture({contents:new Promise(resolve=>{release=resolve;})});
  await f.run('list');
  const review={commandSignal:signal,signal,revision:f.controller.inspect().revision};
  const pending=f.controller.execute({instanceId:'files-1',sessionId:'session-1',operation:'open',
    args:{path:'note.txt',expectedRevision:sha256}}, {}, review);
  await new Promise(r=>setImmediate(r));
  assert.deepEqual(f.calls.map(c=>c[0]),['version','activate','read']);
  assert.equal(f.calls[1][1].commandSignal,signal);
  controller.abort();
  release({data,sha256});
  await assert.rejects(pending,{name:'AbortError'});
  assert.equal(f.calls.some(c=>c[0]==='open'),false);
});

test('a delayed approved selection must still belong to the reviewed folder view',async()=>{
  const f=fixture(),signal=new AbortController().signal;
  await f.run('list');
  const review={commandSignal:signal,signal,revision:f.controller.inspect().revision};
  const open=()=>f.controller.execute({instanceId:'files-1',sessionId:'session-1',operation:'open',
    args:{path:'note.txt',expectedRevision:sha256}}, {}, review);
  await f.run('list');
  await assert.rejects(open(),/changed/);
  assert.equal(f.calls.length,0);
  review.revision=f.controller.inspect().revision;
  await open();
  assert.equal(f.calls.at(-1)[1].commandSignal,signal);
});
