import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {audioFailure,convertRecording,descriptor} from '../src/convert-audio.mjs';

const digest = data => createHash('sha256').update(data).digest('hex');
const privateText = 'private: /workspace/Hidden/session';
const failure = code => error => {
  assert.equal(error.code,code);
  assert.equal(error.message,audioFailure({code}));
  assert.equal(error.outcome,code==='unconfirmed_save' ? 'unknown' : undefined);
  assert.doesNotMatch(error.message+JSON.stringify(error),/private|Hidden|session|Music\/|[a-f0-9]{64}/);
  return true;
};

// Simulate the worker interface. The sample counts and the FLAC header are
// fixtures, not a substitute for a browser test with the real FFmpeg build.
function fixture(reverse=false,folder='Music/') {
  const wav = new Uint8Array(52);
  wav.set([82,73,70,70,44,0,0,0,87,65,86,69,102,109,116,32,16,0,0,0,1,0,2,0,
    68,172,0,0,16,177,2,0,4,0,16,0,100,97,116,97,8,0,0,0]);
  const flac = new Uint8Array(58);
  flac.set([102,76,97,67,128,0,0,34,16,0,16,0]);
  new DataView(flac.buffer).setUint32(18,(44100<<12)|752);
  flac[25]=2;flac.fill(1,26,42);flac.set([255,248],42);
  const input=reverse?flac:wav,output=reverse?'Copy.WAV':'Copy.flac',format=reverse?'wav':'flac';
  const path=folder+'Café take.'+(reverse?'flac':'WAV'),destination=folder+output;
  const records=new Map(),calls=[],writes=[],device=[],abort=new AbortController();
  const hooks={};
  const put=(name,data)=>{
    const meta={bytes:data.byteLength,sha256:digest(data),acceptedRevision:randomUUID()+'.1'};
    records.set(name,{meta,data:data.slice()});
    return meta;
  };
  put(path,input);
  const list=()=>[...records].map(([p,{meta}])=>({name:p.slice(folder.length),directory:false,bytes:meta.bytes}));
  const files={
    check(){if(hooks.invalid)throw Error(privateText);},
    async list(dir){
      calls.push(['list',dir]);
      assert.equal(dir,folder.slice(0,-1));
      return {entries:hooks.list?.(list())??list()};
    },
    async version(name){
      calls.push(['version',name]);hooks.version?.(name);
      return {...records.get(name).meta};
    },
    async read(name){
      calls.push(['read',name]);
      const {meta,data}=records.get(name);
      const row={sha256:meta.sha256,acceptedRevision:meta.acceptedRevision,data:data.slice()};
      hooks.read?.(name,row);
      return row;
    },
    async write(name,blob,previous,options){
      calls.push(['write',name]);writes.push(name);
      assert.equal(previous,null);
      assert.equal(blob.type,'audio/'+format);
      assert.equal(name,destination);
      assert.equal(options.signal,abort.signal);
      await hooks.beforeWrite?.();
      if(records.has(name))throw Object.assign(Error(privateText),{status:409});
      const receipt={...put(name,new Uint8Array(await blob.arrayBuffer()))};
      await hooks.afterWrite?.(receipt);
      return receipt;
    }
  };
  const args={file:'/workspace/'+path,output,signal:abort.signal,files,
    check(){if(hooks.revoked)throw Error(privateText);},
    openConflictMirror:async()=>({list:async dir=>{
      calls.push(['mirror',dir]);
      assert.equal(dir,'/'+folder.slice(0,-1));
      await hooks.mirror?.();
      return {entries:device};
    }}),
    createFFmpeg(){
      calls.push(['worker']);
      return {dispose(){calls.push(['dispose']);},async run({inputName,outputName,args}){
        calls.push(['encode',inputName,outputName]);
        assert.ok(args.includes('-map_metadata')&&args.includes('-protocol_whitelist'));
        assert.ok(!JSON.stringify(args).includes('Café'));
        await hooks.run?.(outputName);
        if(outputName==='copy.md5')return new TextEncoder().encode('MD5='+'01'.repeat(16));
        return (outputName==='copy.flac'?flac:wav).slice();
      }};
    }};
  const run=extra=>convertRecording({...args,...extra});
  return {args,run,abort,wav,flac,path,input,format,destination,records,calls,writes,device,hooks,put};
}

test('exact public contract, opposite formats in a nested or root folder, independent persisted read and version',async()=>{
  assert.equal(descriptor.id,'convert_audio');
  assert.deepEqual(descriptor.parameters.required,['file','output']);
  assert.deepEqual(Object.keys(descriptor.parameters.properties),['file','output']);
  assert.equal(descriptor.parameters.additionalProperties,false);
  for (const reverse of [false,true]) {
    const f=fixture(reverse,reverse?'':'Music/Live/');
    const before=structuredClone(f.records.get(f.path));
    const result=await f.run();
    assert.deepEqual(result,{path:'/workspace/'+f.destination,format:f.format,durationSeconds:2/44100,
      bytes:reverse?52:58,channels:2,sampleRate:44100,bits:16});
    assert.ok(Object.isFrozen(result));
    assert.deepEqual(f.records.get(f.path),before);
    assert.deepEqual(f.records.get(f.destination).data,reverse?f.wav:f.flac);
    assert.deepEqual(f.writes,[f.destination]);
    assert.deepEqual(f.calls.filter(x=>x[0]==='read'),[['read',f.path],['read',f.destination]]);
    assert.deepEqual(f.calls.at(-1),['version',f.destination]);
    assert.equal(f.calls.filter(x=>x[0]==='encode').length,2);
    assert.equal(f.calls.filter(x=>x[0]==='dispose').length,1);
  }
});

test('ambiguous or noncanonical inputs fail before any file access or worker creation',async()=>{
  const f=fixture();
  for(const file of ['',null,42,'take.wav','Music/take.wav','/tmp/a.wav','/workspace/.a.wav','/workspace/../a.wav',
    '/workspace//a.wav','/workspace/a/./b.wav','/workspace/.hidden/a.wav','/workspace/Music /a.wav',
    '/workspace/a\\b.wav','/workspace/n%2fs.wav','/workspace/https://x.wav','/workspace/a?.wav',
    '/workspace/ab\u202ec.wav','/workspace/N\u0000.wav','/workspace/x\n.wav','/workspace/\ud800.wav',
    '/workspace/*.wav','/workspace/song.mp3','/workspace/song.flac','/workspace/'+('é'.repeat(126))+'.wav',
    '/workspace/'+('a'.repeat(249)+'/').repeat(9)+'x.wav'])
    await assert.rejects(f.run({file}),failure('invalid_input'));
  for(const output of [null,'','.flac','t.wav','t.mp3','./t.flac','../t.flac','/workspace/t.flac','new/t.flac',
    'C:\\t.flac','t*.flac',' t.flac','t\u2067.flac','n#1.flac','t.flac ','\udc00.flac','é'.repeat(126)+'.flac'])
    await assert.rejects(f.run({output}),failure('invalid_input'));
  assert.deepEqual(f.calls,[]);
});

test('requires an active signed workspace, a live caller and a conflict check',async()=>{
  const f=fixture();
  for(const invalid of [{files:{...f.args.files,temporary:true}},{openConflictMirror:null},{signal:undefined},
    {check:undefined},{createFFmpeg:null}])
    await assert.rejects(f.run(invalid),failure('unavailable'));
  await assert.rejects(f.run({check:()=>false}),failure('cancelled'));
  f.hooks.invalid=true;
  await assert.rejects(f.run(),failure('cancelled'));
  f.abort.abort(Error(privateText));
  await assert.rejects(f.run(),failure('cancelled'));
  assert.deepEqual(f.calls,[]);
});

test('the original is pinned before listing, rechecked before the write and never substituted',async()=>{
  for(const stage of ['listing','duplicate','malformed','read','worker','last version','same bytes']){
    const f=fixture();
    const replace=()=>f.put(f.path,f.input);
    if(stage==='listing')f.hooks.list=()=>{replace();};
    if(stage==='duplicate')f.hooks.list=list=>[...list,...list];
    if(stage==='malformed')delete f.records.get(f.path).meta.acceptedRevision;
    if(stage==='read')f.hooks.read=(_,row)=>{row.data[48]++;};
    if(stage==='worker')f.hooks.run=()=>{replace();};
    if(stage==='last version'){
      let reads=0;
      f.hooks.version=()=>{if(++reads===4)replace();};
    }
    if(stage==='same bytes')f.hooks.read=(_,row)=>{row.acceptedRevision=randomUUID()+'.2';};
    await assert.rejects(f.run(),failure('source_changed'));
    assert.deepEqual(f.writes,[]);
  }
});

test('bad media, wrong extension and size limits never reach storage',async()=>{
  for(const stage of ['unsupported','wrong media','oversized','damaged','load','worker']){
    const f=fixture();
    if(stage==='unsupported')f.put(f.path,new Uint8Array([1,2,3]));
    if(stage==='wrong media')f.put(f.path,f.flac);
    if(stage==='oversized')f.records.get(f.path).meta.bytes=16*1024*1024+1;
    if(stage==='damaged')f.flac[25]=3;
    if(stage==='load')f.args.createFFmpeg=()=>{throw Error(privateText);};
    if(stage==='worker')f.hooks.run=()=>{throw Error(privateText);};
    await assert.rejects(f.run(),failure(stage==='load'?'unavailable':'unsupported_audio'));
    assert.deepEqual(f.writes,[]);
    if(['unsupported','wrong media','oversized'].includes(stage))assert.ok(!f.calls.some(x=>x[0]==='worker'));
  }
});

test('dirty, deleted, incompatible or occupied device paths and conflicts during verification refuse a write',async()=>{
  for(const stage of ['conflict','pending','deleted','different','after','final','local name','unavailable']){
    const f=fixture();
    const row={path:'/'+f.path,status:'synced'};
    f.device.push(row);
    if(['conflict','pending'].includes(stage))row.status=stage;
    if(stage==='deleted')row.deleted=true;
    if(stage==='different')row.acceptedRevision=randomUUID()+'.2';
    if(stage==='after')f.hooks.run=()=>{row.status='pending';};
    if(stage==='final')f.hooks.mirror=()=>{
      if(f.calls.filter(x=>x[0]==='mirror').length===3)row.status='pending';
    };
    if(stage==='local name')f.device.push({path:'/'+f.destination,status:'pending'});
    if(stage==='unavailable')f.hooks.mirror=()=>{throw Error(privateText);};
    await assert.rejects(f.run(),failure(stage==='local name'?'destination_exists':'device_conflict'));
    assert.deepEqual(f.writes,[]);
  }
});

test('collisions are never overwritten, renamed automatically or retried',async()=>{
  for(const late of [false,true]){
    const f=fixture(),other=new Uint8Array([2,3,4]);
    const create=()=>f.put(f.destination,other);
    if(late)f.hooks.beforeWrite=create;else create();
    await assert.rejects(f.run(),failure('destination_exists'));
    assert.deepEqual(f.records.get(f.destination).data,other);
    assert.equal(f.records.size,2);
    assert.equal(f.writes.length,Number(late));
  }
  const f=fixture();
  f.hooks.beforeWrite=()=>{throw Object.assign(Error(privateText),{status:507});};
  await assert.rejects(f.run(),failure('insufficient_storage'));
});

test('no write after cancelled load, revoked access or worker interruption',async()=>{
  for(const stage of ['load','worker','before storage','check']){
    const f=fixture(),cancel=()=>f.abort.abort(Error(privateText));
    if(stage==='load')f.args.createFFmpeg=()=>{cancel();return {dispose(){}};};
    if(stage==='worker')f.hooks.run=cancel;
    if(stage==='before storage')f.hooks.mirror=()=>{
      if(f.calls.filter(x=>x[0]==='mirror').length===3)cancel();
    };
    if(stage==='check')f.hooks.run=()=>{f.hooks.revoked=true;};
    await assert.rejects(f.run(),failure('cancelled'));
    assert.deepEqual(f.writes,[]);
  }
});

test('late cancellation, mismatched receipts, replacements and uncertainty report only one unverified attempt',async()=>{
  for(const stage of ['aborted','revoked','lost','quota','missing','revision','identity','digest','bytes','changed',
      'version','source','read','data','unavailable']){
    const f=fixture();
    f.hooks.afterWrite=receipt=>{
      if(stage==='aborted')f.abort.abort(Error(privateText));
      if(stage==='revoked')f.hooks.revoked=true;
      if(stage==='lost')throw Object.assign(Error(privateText),{outcome:'unknown',status:409});
      if(stage==='quota')throw Object.assign(Error(privateText),{outcome:'unknown',status:507});
      if(stage==='missing')delete receipt.acceptedRevision;
      if(stage==='revision')receipt.acceptedRevision=randomUUID()+'.2';
      if(stage==='identity')receipt.acceptedRevision=f.records.get(f.path).meta.acceptedRevision;
      if(stage==='digest')receipt.sha256='0'.repeat(64);
      if(stage==='bytes')receipt.bytes++;
      if(stage==='changed')f.put(f.destination,f.flac);
      if(stage==='source')f.put(f.path,f.input);
    };
    f.hooks.read=(path,row)=>{
      if(path!==f.destination)return;
      if(stage==='read')row.acceptedRevision=randomUUID()+'.1';
      if(stage==='data')row.data[52]++;
      if(stage==='unavailable')throw Error(privateText);
      if(stage==='version')f.put(f.destination,f.flac);
    };
    await assert.rejects(f.run(),failure('unconfirmed_save'));
    assert.deepEqual(f.writes,[f.destination]);
    assert.equal(f.records.size,2);
  }
});

test('error formatting never reads untrusted text and defaults to uncertain save',()=>{
  const unknown=audioFailure({code:'unconfirmed_save'});
  for(const error of [null,{},Error(privateText),{code:'toString'},{code:'__proto__'},{get code(){throw Error(privateText);}}])
    assert.equal(audioFailure(error),unknown);
  assert.equal(audioFailure({code:'source_changed',get message(){throw Error(privateText);}}),audioFailure({code:'source_changed'}));
  assert.doesNotMatch(unknown,/private/);
  assert.match(unknown,/Do not retry/);
});

test('version changes during the last device check and stale listing pins stop before storage',async()=>{
  for(const stage of ['last mirror','listing','old device','pending delete']){
    const f=fixture();
    if(stage==='last mirror')f.hooks.mirror=()=>{
      if(f.calls.filter(([name])=>name==='mirror').length===3)f.put(f.path,f.input);
    };
    if(stage==='listing')f.hooks.list=rows=>rows.map(row=>({...row,acceptedRevision:randomUUID()+'.9'}));
    if(stage==='old device')f.device.push({path:'/'+f.path,status:'synced',bytes:3});
    if(stage==='pending delete')f.args.openConflictMirror=async()=>({
      list:async()=>({entries:[]}),status:async()=>({pending:1,conflicts:0})
    });
    await assert.rejects(f.run(),failure(stage==='last mirror'||stage==='listing'?'source_changed':'device_conflict'));
    assert.equal(f.writes.length,0);
  }
});

test('contradictory write acknowledgements never report success from a coincidental matching file',async()=>{
  for(const value of [{path:'different.flac'},{outcome:'unknown'},{committed:false},{error:true}]){
    const f=fixture();
    f.hooks.afterWrite=receipt=>Object.assign(receipt,value);
    await assert.rejects(f.run(),failure('unconfirmed_save'));
    assert.deepEqual(f.writes,[f.destination]);
  }
});

test('a single failed scope check during post-save refresh cannot be forgotten when access returns',async()=>{
  const f=fixture();
  let failOnce=false;
  f.hooks.list=rows=>{failOnce=!!f.writes.length;return rows;};
  await assert.rejects(f.run({check(){
    if(failOnce){ failOnce=false;throw Error(privateText); }
  }}),failure('unconfirmed_save'));
  assert.deepEqual(f.writes,[f.destination]);
  assert.equal(f.calls.filter(([op,path])=>op==='read' && path===f.destination).length,0);
});
