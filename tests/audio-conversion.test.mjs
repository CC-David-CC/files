import test from 'node:test';
import assert from 'node:assert/strict';
import {audioTarget, inspectAudio, convertAudio, MAX_AUDIO_INPUT_BYTES, MAX_AUDIO_OUTPUT_BYTES} from '../src/audio-conversion.mjs';

const text = data => new TextEncoder().encode(data);
function wave() {
  const b = new Uint8Array(52), v = new DataView(b.buffer);
  b.set(text('RIFF')); v.setUint32(4,44,true);
  b.set(text('WAVEfmt '),8); v.setUint32(16,16,true);
  v.setUint16(20,1,true); v.setUint16(22,2,true);
  v.setUint32(24,44100,true); v.setUint32(28,176400,true);
  v.setUint16(32,4,true); v.setUint16(34,16,true);
  b.set(text('data'),36); v.setUint32(40,8,true);
  b.set([0,0,255,255,0,128,255,127],44);
  return b;
}

// Dummy compressed payload for parser and worker-contract tests. Real decoding
// and checksum validation are exercised separately by audio-engine.py.
function flac() {
  const b = new Uint8Array(58), v = new DataView(b.buffer);
  b.set(text('fLaC')); b[4] = 128; b[7] = 34;
  v.setUint16(8,4096); v.setUint16(10,4096);
  v.setUint32(18,(44100 << 12) | (1 << 9) | (15 << 4));
  b[25] = 2; b.fill(1,26,42); v.setUint16(42,0xfff8);
  return b;
}

test('recognize supported Files leaves and no path expressions or URLs', () => {
  assert.equal(audioTarget('a b/Tone.WAV'),'flac');
  assert.equal(audioTarget('tone.FlAc'),'wav');
  for (const s of [null,{},'x.mp3','x.wav.sh','.wav','../x.wav','file:input.wav','a\n.wav','http://s/a.wav','x\\y.wav']) {
    assert.equal(audioTarget(s),null);
  }
});

test('strict WAV single-stream structure and PCM checks, including subviews', () => {
  const b = new Uint8Array(100); b.set(wave(),11);
  assert.deepEqual(inspectAudio(b.subarray(11,63),'wav'),
    {format:'wav',channels:2,sampleRate:44100,frames:2,bits:16});
  for (const [i,x] of [[0,0],[4,80],[8,0],[16,14],[20,3],[22,6],[24,0],[28,0],[32,1],[34,24],[36,0],[40,5]]) {
    const bad = wave(); bad[i] = x;
    assert.throws(() => inspectAudio(bad,'wav'),Error,'offset '+i);
  }
  const multiple = new Uint8Array([...wave(),...wave().slice(36)]);
  multiple[4] += 16;
  assert.throws(() => inspectAudio(multiple,'wav'));
  const partial = wave().slice(0,50);
  partial[4] -= 2; partial[40] = 6;
  assert.throws(() => inspectAudio(partial,'wav'));
});

test('FLAC requires 16-bit STREAMINFO, known length, sample checksum and first frame', () => {
  assert.deepEqual(inspectAudio(flac(),'flac'),{format:'flac',channels:2,sampleRate:44100,frames:2,bits:16});
  for (const [i,x] of [[0,0],[4,0],[7,32],[8,0],[18,0],[20,0],[21,0],[25,0],[42,0]]) {
    const bad = flac(); bad[i] = x;
    assert.throws(() => inspectAudio(bad,'flac'),Error,'offset '+i);
  }
  assert.throws(() => inspectAudio(flac().fill(0,26,42),'flac'),/checksum/);
  assert.throws(() => inspectAudio(flac().fill(255,22,26),'flac'),/15 MiB/);
  for (const type of [0,2,5,6,127]) {
    const extra = new Uint8Array([...flac().slice(0,42),128+type,0,0,0,...flac().slice(42)]);
    extra[4] = 0;
    assert.throws(() => inspectAudio(extra,'flac'));
  }
});

test('invalid inputs fail before the worker loads', async () => {
  let loaded = false;
  const createFFmpeg = () => { loaded=true; };
  for (const [input,format] of [[wave(),'wav'],[flac(),'flac'],[text('#EXTM3U'),'wav'],
    [new Uint8Array(MAX_AUDIO_INPUT_BYTES+1),'flac'],[wave(),'FLAC'],[wave(),'mp3'],['https://example.invalid/x.wav','flac']]) {
    await assert.rejects(convertAudio({input,format,createFFmpeg}));
  }
  assert.equal(loaded,false);
});

test('inputs are captured, tags discarded, arguments exclusively fixed and output verified', async () => {
  const secret = text('INFOhttps://invalid.example/path');
  const tag = new Uint8Array([...text('LIST'),secret.length,0,0,0,...secret]);
  const input = new Uint8Array([...wave(),...tag]); input[4] += tag.length;
  const runs = [], stages = [];
  let disposed = 0;
  const result = await convertAudio({input,format:'flac',path:'../file',inputName:'stdin',args:['-version'],
    onStage:stage=>stages.push(stage),
    createFFmpeg:() => {
      input.fill(0);
      return {dispose(){disposed++;},run(request){
        runs.push(request);
        return runs.length === 1 ? flac() : wave();
      }};
    }});
  assert.deepEqual(result,flac());
  assert.deepEqual(stages,['checking','loading','converting','verifying']);
  assert.equal(disposed,1);
  assert.equal(runs.length,2);
  assert.deepEqual(runs[0].input,wave());
  assert.deepEqual(runs[1].input,flac());
  for (const {inputName,outputName,args,timeout} of runs) {
    const from = args[7], to = args.at(-2);
    assert.equal(inputName,'source.'+from);
    assert.equal(outputName,'copy.'+to);
    assert.deepEqual(args,['-xerror','-noauto_conversion_filters','-protocol_whitelist','file',
      '-err_detect','explode','-f',from,'-i',inputName,'-map','0:a:0','-map_metadata','-1',
      '-bitexact','-c:a',to==='flac'?'flac':'pcm_s16le','-fs',String(MAX_AUDIO_OUTPUT_BYTES),'-f',to,outputName]);
    assert.equal(timeout,60000);
  }
});

test('reject altered samples, oversized output, tag-only input and private diagnostics', async () => {
  for (const bad of [wave().fill(0,44),new Uint8Array(MAX_AUDIO_OUTPUT_BYTES+1),text('tag'),
    () => {throw Error('PRIVATE');}]) {
    let disposed = 0, runs = 0;
    await assert.rejects(convertAudio({input:wave(),format:'flac',createFFmpeg:() => ({
      run(){if (!runs++) return flac(); return typeof bad === 'function' ? bad() : bad;},
      dispose(){disposed++;}
    })}),e=>!e.message.includes('PRIVATE'));
    assert.equal(disposed,1);
  }
  await assert.rejects(convertAudio({input:wave(),format:'flac',createFFmpeg(){throw Error('PRIVATE');}}),/could not load/);
});

test('cancel during factory load returns promptly and disposes even a late tool', async () => {
  let resolve, disposed=0;
  const controller = new AbortController();
  const promise = convertAudio({input:wave(),format:'flac',signal:controller.signal,
    createFFmpeg:()=>new Promise(done=>{resolve=done;})});
  controller.abort('PRIVATE');
  await assert.rejects(promise,{name:'AbortError',message:'Conversion cancelled.'});
  resolve({dispose(){disposed++;}});
  await Promise.resolve();
  assert.equal(disposed,1);
});

test('cancel before dispatch, during a hung run or before verification never publishes a result', async () => {
  for (const phase of ['checking','converting','running','verifying']) {
    const c = new AbortController();
    let disposed=0,runs=0;
    await assert.rejects(convertAudio({input:wave(),format:'flac',signal:c.signal,
      onStage(stage){if(stage===phase)c.abort();},createFFmpeg:()=>({
        run(){runs++;if(phase==='running'){c.abort();return new Promise(()=>{});}return flac();},
        dispose(){disposed++;}
      })}),{name:'AbortError'});
    assert.equal(disposed,phase==='checking'?0:1);
    assert.equal(runs,['running','verifying'].includes(phase)?1:0);
  }
});
