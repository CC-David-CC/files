"""Offline Chromium exercise. Pass the packaged FFmpeg 1600c695... directory."""
import hashlib
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread
from pathlib import Path
from playwright.sync_api import sync_playwright

files = {
    'index.mjs': '4001a76497476d403c5d16cec371b5da4d9ce2db76cb4eb1a87a946a3b2aa996',
    'workers/engine.mjs': 'f8795dfa3ac9edc362a2a35fea65dcef4a13e6bcd5e651671488387d3b4876ef',
    'ffmpeg-core.wasm': '9f57947a5bd530d8f00c5b3f2cb2a3492faa7e5d823315342d6a8656d0a6b7b7',
    'ffmpeg-core.js': '67a48f11645f85439f3fde4f2119042c16b374b910206b7a7a24f342e28dcae3',
}
assets = {key: (Path(sys.argv[1]) / key).read_bytes() for key in files}
for key, data in assets.items():
    assert hashlib.sha256(data).hexdigest() == files[key], key
assets['conversion.mjs'] = (Path(__file__).resolve().parents[1]/'src/audio-conversion.mjs').read_bytes()
assets[''] = b'<!doctype html><title>Audio conversion</title>'
blocked = []
class Local(BaseHTTPRequestHandler):
    def do_GET(self):
        key = self.path.removeprefix('/')
        if key not in assets:
            blocked.append(key)
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header('Content-Type', 'application/wasm' if key.endswith('wasm')
                         else 'text/javascript' if key else 'text/html')
        self.send_header('Content-Length', str(len(assets[key])))
        self.end_headers()
        self.wfile.write(assets[key])

    def log_message(self, *args):
        pass

with ThreadingHTTPServer(('127.0.0.1', 0), Local) as httpd, sync_playwright() as pw:
    origin = f'http://127.0.0.1:{httpd.server_port}/'
    Thread(target=httpd.serve_forever, daemon=True).start()
    def route(req):
        if req.request.url.startswith(origin) and req.request.method == 'GET':
            return req.continue_()
        blocked.append(req.request.url)
        return req.abort()
    browser = pw.chromium.launch()
    page = browser.new_page(service_workers='block')
    page.context.route('**/*', route)
    page.on('console', lambda msg: print(msg.text))
    page.goto(origin)
    page.evaluate("""async () => {
      const {createFFmpeg} = await import('/index.mjs');
      const {convertAudio,inspectAudio} = await import('/conversion.mjs');
      const assert = (ok,reason) => { if(!ok) throw Error(reason); };
      function tone(rate,channels,frames=rate) {
        const size=frames*channels*2;
        const bytes=new Uint8Array(44+size), v=new DataView(bytes.buffer);
        const text=(i,s)=>bytes.set(new TextEncoder().encode(s),i);
        text(0,'RIFF');v.setUint32(4,size+36,true);text(8,'WAVEfmt ');
        v.setUint32(16,16,true);v.setUint16(20,1,true);v.setUint16(22,channels,true);
        v.setUint32(24,rate,true);v.setUint32(28,rate*channels*2,true);
        v.setUint16(32,channels*2,true);v.setUint16(34,16,true);
        text(36,'data');v.setUint32(40,size,true);
        for(let i=0;i<frames*channels;i++)v.setInt16(44+i*2,(i*1091)%65536-32768,true);
        return bytes;
      }
      let workers=0,disposed=0;
      const factory=()=>{
        workers++;
        const tool=createFFmpeg();
        return {run:tool.run,dispose(){disposed++;tool.dispose()}};
      };
      const convert=(input,format,extra={})=>convertAudio({input,format,createFFmpeg:factory,...extra});
      async function roundtrip(rate,channels,frames){
        const wav=tone(rate,channels,frames);
        const flac=await convert(wav,'flac');
        const copy=await convert(flac,'wav');
        assert(copy.length===wav.length&&copy.every((n,i)=>n===wav[i]),'different samples');
        assert(inspectAudio(flac,'flac').frames===((frames??rate))&&flac[4]===128,'FLAC length or tags');
        console.log('PASS',rate,channels,(wav.length-44)/2,'exact samples');
        return flac;
      }
      const fixture=await roundtrip(44100,1);
      await roundtrip(48000,2);
      await roundtrip(96000,2,9907);
      for (const rate of [8000,11025,12000,16000,22050,24000,32000,88200]) await roundtrip(rate,1,5003);
      const rejected=async (input,why)=>{
        let failure;
        try { await convert(input,'wav'); } catch(e) { failure=e; }
        assert(failure,'accepted '+why);
        console.log('PASS rejected',why);
      };
      const corrupt=(i,mask)=>{const data=fixture.slice();data[i]^=mask;return data;};
      await rejected(corrupt(26,128),'wrong decoded checksum');
      await rejected(corrupt(25,1),'wrong decoded length');
      const wrongRate=fixture.slice(), header=new DataView(wrongRate.buffer);
      header.setUint32(18,(48000<<12)|(header.getUint32(18)&4095));
      await rejected(wrongRate,'wrong sample rate');
      await rejected(corrupt(60,4),'damaged FLAC frame');
      await rejected(fixture.slice(0,-4),'truncated frame');
      await rejected(new Uint8Array([...fixture,...fixture]),'extra FLAC stream');
      // User metadata is neither interpreted nor copied.
      const comment=new TextEncoder().encode('https://invalid.example/DO_NOT_FOLLOW');
      const tagged=new Uint8Array([...fixture.subarray(0,42),132,0,0,comment.length,...comment,...fixture.subarray(42)]);
      tagged[4]=0;
      const cleaned=await convert(tagged,'wav');
      assert(cleaned.length===88244,'comment reached WAV');
      const cancel=new AbortController();
      const aborted=convert(fixture,'wav',{signal:cancel.signal,onStage(stage){
        if(stage==='converting')setTimeout(()=>cancel.abort(),1);
      }});
      const another=roundtrip(44100,2,9991);
      await aborted.then(()=>{throw Error('cancel failed')},e=>assert(e.name==='AbortError','wrong error'));
      await another;
      console.log('PASS cancel, independent caller and recovery');
      assert(workers===disposed,'leaked tool');
    }""")
    browser.close()
    httpd.shutdown()
assert not blocked, blocked
