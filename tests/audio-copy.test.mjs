import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {prepareAudioCopy,copyNameError} from '../src/audio-copy.mjs';
import {createFilesController} from '../src/controller.mjs';

function fixture() {
  const wav = new Uint8Array(52);
  wav.set([82,73,70,70,44,0,0,0,87,65,86,69,102,109,116,32,16,0,0,0,1,0,2,0,
    68,172,0,0,16,177,2,0,4,0,16,0,100,97,116,97,8,0,0,0]);
  const flac = new Uint8Array(58);
  flac.set([102,76,97,67,128,0,0,34,16,0,16,0]);
  new DataView(flac.buffer).setUint32(18,(44100<<12)|752);
  flac[25]=2; flac.fill(1,26,42); flac.set([255,248],42);
  const source='Music/first.wav', destination='Music/take.flac';
  const records = new Map(), abort = new AbortController(), opened=[], writes=[], reads=[];
  function put(path,data=wav) {
    const metadata = {bytes:data.length,sha256:createHash('sha256').update(data).digest('hex'),acceptedRevision:randomUUID()+'.1'};
    records.set(path,{data,metadata});
    return metadata;
  }
  put(source);
  const files = {
    check() {},
    async list() { return {entries:[...records].map(([path,{data}])=>({name:path.split('/').at(-1),directory:false,bytes:data.length}))}; },
    async version(path){return records.get(path).metadata;},
    async read(path){reads.push(path);return {...records.get(path).metadata,data:records.get(path).data.slice()};},
    async write(path,blob,prior,{signal}){
      assert.equal(prior,null);
      assert.equal(signal,abort.signal);
      writes.push(path);
      if(records.has(path))throw Object.assign(Error('conflict'),{status:409});
      return put(path,new Uint8Array(await blob.arrayBuffer()));
    }
  };
  const auth = {allow:()=>true}, instance = {instanceId:'files',sessionId:'session'};
  const controller=createFilesController({...instance,files,authorize:(_,op)=>auth.allow(op),
    activateFile(){throw Error('Path-only activation');},openFile:file=>opened.push(file)});
  const execute=(operation,args,review)=>controller.execute({...instance,operation,args},{},review);
  const prepare=async extra=>{
    await execute('list',{path:'Music'});
    return prepareAudioCopy({
      path:source,revision:controller.inspect().revision,execute,inspect:controller.inspect,
      signal:abort.signal,createFFmpeg:()=>({dispose(){},run({outputName}){return outputName.endsWith('.flac')?flac:wav;}}),
      ...extra
    });
  };
  return {prepare,execute,abort,auth,files,source,destination,records,put,opened,writes,reads,flac};
}

test('reject a same-byte replacement after listing and invalidate a stale pending dialog',async()=>{
  const s=fixture();
  const expected=await s.files.version(s.source);
  s.put(s.source);
  await assert.rejects(s.prepare({expected}),/original changed/);
  const copy=await s.prepare({expected:await s.files.version(s.source)});
  copy.check();
  await s.execute('list',{path:'Music'});
  assert.throws(()=>copy.check(),/folder changed/);
  assert.deepEqual([s.reads,s.writes],[[],[]]);
});

test('copy names must be unused leaves with the matching extension', () => {
  for(const name of ['.flac','../a.flac','/tmp/a.flac','a\\b.flac','a#.flac','x%20.flac','x?.flac','a.wav',
    'a.flac ',' leading.flac','a\u202e.flac','http://host/a.flac','a\0.flac','ø'.repeat(126)+'.flac']) {
    assert.ok(copyNameError(name,'flac'),name);
  }
  assert.equal(copyNameError('Take three.FLAC','flac'),'');
});

test('convert and save are separate, private, single-use and bind the opened copy', async () => {
  const f=fixture();
  f.put('Music/first.flac',f.flac);
  const review=await f.prepare();
  assert.equal(review.suggested,'first (1).flac');
  assert.deepEqual(f.reads,[]);
  await assert.rejects(review.save('take.flac'),/Convert/);
  const info=await review.convert();
  assert.equal(info.bytes,f.flac.length);
  assert.deepEqual(f.writes,[]);
  await assert.rejects(review.save('first.flac'),/already/);
  await assert.rejects(review.save('../escape.flac'),/filename/);
  const saved=await review.save('take.flac');
  assert.deepEqual(saved,{path:f.destination,listed:true});
  assert.deepEqual(f.writes,[f.destination]);
  await assert.rejects(review.save('again.flac'));
  await review.open();
  assert.equal(f.opened[0].acceptedRevision,f.records.get(f.destination).metadata.acceptedRevision);
  assert.deepEqual(f.opened[0].data,f.flac);
  assert.deepEqual(f.reads,[f.source,f.destination]);
  await assert.rejects(review.open());
});

test('replace with identical bytes before conversion or during authorization never writes', async () => {
  for (const phase of ['before','approval']) {
    const f=fixture(), review=await f.prepare();
    if (phase==='before') {
      f.put(f.source);
      await assert.rejects(review.convert(),/changed/);
    } else {
      await review.convert();
      f.auth.allow=op=>{if(op.operation==='import')f.put(f.source);return true;};
      await assert.rejects(review.save('take.flac'),/changed/);
    }
    assert.deepEqual(f.writes,[]);
  }
});

test('wrong read bytes, missing revision and oversized recordings fail closed', async () => {
  const f=fixture();
  const review=await f.prepare();
  f.records.get(f.source).data[45]++;
  await assert.rejects(review.convert(),/changed/);
  const metadata=f.records.get(f.source).metadata;
  delete metadata.acceptedRevision;
  await assert.rejects(f.prepare(),/changed/);
  f.put(f.source,new Uint8Array(16*1024*1024+1));
  await assert.rejects(f.prepare(),/16 MiB/);
  assert.deepEqual(f.reads,[f.source]);
});

test('stale listing, pending device edit and cancelled review cannot commit',async()=>{
  for(const phase of ['listed','aborted','device']) {
    const f=fixture(), entries=[];
    const review=await f.prepare({openConflictMirror:async()=>({list:async()=>({entries})})});
    await review.convert();
    if (phase==='listed') await f.execute('list');
    if (phase==='aborted') f.abort.abort();
    if (phase==='device') entries.push({path:'/'+f.source,status:'pending'});
    await assert.rejects(review.save('take.flac'));
    assert.deepEqual(f.writes,[]);
  }
});

test('late collision leaves the private output ready under another name',async()=>{
  const f=fixture(),review=await f.prepare();
  await review.convert();
  const other=f.put(f.destination);
  await assert.rejects(review.save('take.flac'),/already/);
  await review.save('alternate.flac');
  assert.equal(f.records.get(f.destination).metadata,other);
  f.put('Music/alternate.flac',f.flac);
  await assert.rejects(review.open(),/changed/);
  assert.deepEqual(f.opened,[]);
});

test('uncertain write or mismatched receipt blocks a duplicate save and open',async()=>{
  for(const outcome of ['unknown','wrong']) {
    const f=fixture(),review=await f.prepare();
    await review.convert();
    const write=f.files.write;
    f.files.write=async(...args)=>{
      const result=await write(...args);
      if (outcome==='unknown') throw Object.assign(Error('timeout'),{outcome:'unknown',status:409});
      return {...result,sha256:'0'.repeat(64)};
    };
    await assert.rejects(review.save('take.flac'),/Check the folder/);
    await assert.rejects(review.save('another.flac'));
    await assert.rejects(review.open());
    assert.deepEqual(f.writes,[f.destination]);
  }
});
