import {test} from 'node:test';
import {createHash,randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {flipPhotoCopy,photoFailure,pngSize} from '../src/photo-copy.mjs';

const digest=async b=>createHash('sha256').update(b instanceof ArrayBuffer?new Uint8Array(b):b).digest('hex');
// Simulated decoder and two distinct pixels. The real renderer and PNG
// decoder are tested separately in the assembled browser.
const header=(colour=6)=>new Uint8Array([
  137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82,0,0,0,2,0,0,0,1,8,colour,0,0,0,0,0,0,0,
  0,0,0,1,73,68,65,84,1,0,0,0,0,0,0,0,0,73,69,78,68,0,0,0,0
]);
test('header check rejects animations, oversized or hidden data, malformed and unsupported profiles',async()=>{
  assert.deepEqual(await pngSize(header(),digest),{width:2,height:1});
  for(const b of [header(0),header().slice(0,-1),new Uint8Array([...header(),1]),
      header().with(18,17),header().with(24,16),header().with(18,16).with(22,16)]) {
    assert.equal(await pngSize(b,digest),undefined);
  }
  for (const key of ['acTL','iCCP','eXIf','zTXt']) {
    const b=header();b.set(new TextEncoder().encode(key),37);
    assert.equal(await pngSize(b,digest),undefined);
  }
});

async function probe(t,mode) {
  const source='Pictures/Board.png',dest='Pictures/Flip.png';
  const rows=new Map(),writes=[],hooks={};
  async function store(path,data) {
    const meta={bytes:data.length,acceptedRevision:randomUUID()+'.1',sha256:await digest(data)};
    rows.set(path,{data,meta});
    return meta;
  }
  const original=await store(source,header());
  const abort=new AbortController();
  let edits=0;
  const files={
    check(){if(hooks.revoked)throw Error('Private account details');},
    async version(path){return rows.get(path).meta;},
    async list(){return {entries:[...rows].map(([path,{meta}])=>({name:path.split('/')[1],bytes:meta.bytes,directory:false}))};},
    async read(path){return {...rows.get(path).meta,data:rows.get(path).data.slice()};},
    async write(path,blob,previous,{signal}) {
      assert.equal(previous,null);assert.equal(signal,abort.signal);
      assert.equal(path,dest);assert.equal(blob.type,'image/png');
      writes.push(path);
      if(mode==='late collision')throw Object.assign(Error(),{status:409});
      const saved=await store(path,new Uint8Array(await blob.arrayBuffer()));
      if(mode==='lost ack')throw Error('Private details');
      if(mode==='replaced copy')await store(path,rows.get(path).data);
      if(mode==='wrong digest')return {...saved,sha256:original.sha256};
      return saved;
    }
  };
  const previous=['createImageBitmap','OffscreenCanvas'].map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)]);
  t.after(()=>{for(const [k,d] of previous){if(d)Object.defineProperty(globalThis,k,d);else delete globalThis[k];}});
  globalThis.createImageBitmap=async blob=>({width:2,height:1,close(){},tag:new Uint8Array(await blob.arrayBuffer())[41]});
  globalThis.OffscreenCanvas=class{
    getContext(){return {drawImage:i=>this.tag=i.tag,getImageData:()=>({data:new Uint32Array(this.tag===1?[1,2]:[2,1])})};}
  };
  const options={
    file:'/workspace/'+source,output:'Flip.png',files,signal:abort.signal,check:files.check,
    openConflictMirror:async()=>({list:async()=>({entries:mode==='pending'?[{path:'/'+source,status:'pending'}]:[]})}),
    async editPhoto(name,bytes){
      assert.equal(name,'Board.png');assert.deepEqual(new Uint8Array(bytes),header());++edits;
      if(mode==='swapped source')await store(source,header());
      if(mode==='cancelled')abort.abort();
      if(mode==='revoked')hooks.revoked=true;
      return {width:mode==='size'?4:2,height:1,bytes:header().with(41,mode==='unflipped'?1:2)};
    }
  };
  if(mode==='occupied')await store(dest,header());
  if(mode==='same')options.output='BOARD.PNG';
  if(mode==='parent')options.output='../Board.png';
  if(mode==='ok') {
    assert.deepEqual(await flipPhotoCopy(options),{path:'/workspace/'+dest,format:'png',operation:'flipped horizontally',
      width:2,height:1,bytes:header().length});
    assert.equal(await files.version(source),original);
    assert.equal(edits,1);
  } else {
    await assert.rejects(flipPhotoCopy(options),error=>{
      assert.equal(error.code,expectations[mode]);
      assert.doesNotMatch(photoFailure(error),/Private|Pictures\/Board/);
      return true;
    });
  }
  assert.deepEqual(writes,['ok','lost ack','replaced copy','wrong digest','late collision'].includes(mode)?[dest]:[]);
  if(['occupied','parent','same','pending'].includes(mode))assert.equal(edits,0);
}

const expectations={
  ok:null,occupied:'destination_exists',parent:'invalid_input',same:'invalid_input',pending:'device_conflict',
  'swapped source':'source_changed',cancelled:'cancelled',revoked:'cancelled',size:'photo_failed',unflipped:'photo_failed',
  'late collision':'destination_exists','lost ack':'unconfirmed_save','replaced copy':'unconfirmed_save','wrong digest':'unconfirmed_save'
};
for(const mode of Object.keys(expectations))test('PNG copy '+mode,t=>probe(t,mode));
