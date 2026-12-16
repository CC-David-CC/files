import assert from 'node:assert/strict';
import test from 'node:test';
import {recordingReviews,presentRecording} from '../src/audio-review.mjs';

const path = 'Audio/take.wav', revision = 11;
const request = {path,revision,format:'flac'};
const pin = {acceptedRevision:crypto.randomUUID()+'.1',bytes:44100,sha256:'f'.repeat(64)};
const turn = () => new Promise(resolve=>setImmediate(resolve));
function fixture(version=async()=>pin) {
  const token=Symbol();
  const state={entries:[{path,bytes:pin.bytes},{path:'Audio/hidden.wav',bytes:pin.bytes}]};
  const listing={revision,entries:[{path},{path:'Audio/folder.flac',directory:true},{path:'Audio/file.txt'}]};
  const result={};
  const list={kind:'list',token,accept:paths=>{result.paths=paths;return true;}};
  const offer={kind:'prepare',token,path,format:'flac'};
  const control=new AbortController();
  const calls=[];
  const page=recordingReviews(async name=>{calls.push(name);return version(name);});
  const capture=()=>page.capture(list,listing,state,control.signal);
  return {result,state,listing,capture,offer,control,page,calls};
}

test('capture reads metadata for listed recordings only, once per approval',async()=>{
  const s=fixture();
  await s.capture();
  assert.deepEqual(s.calls,[path]);
  assert.deepEqual(s.result,{paths:[path]});
  assert.deepEqual(s.page.take(s.offer,request),pin);
  assert.throws(()=>s.page.take(s.offer,request));
});
test('reject another page, hidden path, wrong output, extra option or changed revision',async()=>{
  const s=fixture();
  await s.capture();
  for(const change of [{path:'Audio/hidden.wav'},{revision:12},{format:'wav'},{destination:'overwrite.wav'},{args:[]}])
    assert.throws(()=>s.page.take(s.offer,{...request,...change}));
  assert.throws(()=>s.page.take({...s.offer,token:Symbol()},request));
  s.page.reset();
  assert.throws(()=>s.page.take(s.offer,request));
});
test('a missing revision, skipped oversized file, unavailable metadata or unsupported name gives no offer',async()=>{
  for(const value of [null,{}, {...pin,bytes:22},{...pin,acceptedRevision:null},{...pin,sha256:'bad'}]){
    const s=fixture(async()=>value);
    await s.capture();
    assert.deepEqual(s.result.paths,[]);
  }
  const s=fixture();
  s.state.entries[0].bytes=20*1024*1024;
  for(const name of ['Audio/.x.wav','Audio/%20.wav','Audio/bad?.flac','Audio/bad#.flac','Audio/x:2.wav']){
    s.listing.entries.push({path:name});s.state.entries.push({path:name,bytes:pin.bytes});
  }
  await s.capture();
  assert.deepEqual(s.calls,[]);
  assert.deepEqual(s.result.paths,[]);
});
test('inspection supersession, withdrawal and duplicate captures fail closed',async()=>{
  for(const cancel of [s=>s.page.reset(),s=>s.control.abort()]){
    let finish;
    const s=fixture(()=>new Promise(resolve=>finish=resolve));
    const pending=s.capture();
    cancel(s);
    finish(pin);
    await assert.rejects(pending);
    assert.deepEqual(s.result,{});
  }
});
test('the metadata read pool is bounded independently of the number of visible names',async()=>{
  let active=0,peak=0;
  const s=fixture(async()=>{peak=Math.max(++active,peak);await turn();active--;return pin;});
  s.listing.entries=s.state.entries=Array.from({length:50},(_,i)=>({path:i+'.wav',bytes:pin.bytes}));
  await s.capture();
  assert.equal(s.result.paths.length,50);
  assert.equal(peak,3);
});
test('withdraw a pending review but detach the visible Files dialog at consent handoff',async()=>{
  for(const mode of ['early','waiting','deny','late','detached','view']){
    const command=new AbortController(),view=new AbortController();
    let ready,visible=0,end,signal;
    if(mode==='early')command.abort();
    const present=()=>presentRecording({viewSignal:view.signal,commandSignal:command.signal,
      approval:{ready:()=>new Promise(resolve=>ready=resolve),accept:()=>mode!=='late'},
      present:async item=>{
        signal=item.signal;
        await item.beforeShow();
        item.shown();
        visible++;
        await new Promise(resolve=>end=resolve);
      }});
    if(mode==='early'){assert.throws(present);continue;}
    const result=present();
    await turn();
    if(mode==='view')view.abort();
    if(mode==='waiting')command.abort();
    ready(mode!=='deny');
    if(mode!=='detached'){
      await assert.rejects(result);
      assert.equal(visible,0);
    }else{
      assert.deepEqual(await result,{status:'prepared'});
      command.abort();
      assert.equal(signal.aborted,false);
      assert.equal(visible,1);
      view.abort();
      assert.equal(signal.aborted,true);
      end();
    }
  }
});
