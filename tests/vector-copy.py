"""Isolated Chromium test for VectorCraft SVG copies through the Files controller."""
import os
from pathlib import Path

from playwright.sync_api import sync_playwright

source = Path(__file__).resolve().parents[1] / 'src'
origin = 'https://vector-files.invalid/'
assets = {'': '<!doctype html><title>Vector copy</title><link rel="icon" href="data:,">'}
for module in ('controller', 'checked-copy', 'photo-copy', 'vector-artwork'):
    name = module + '.mjs'
    assets[name] = (source / name).read_text(encoding='utf-8')
requests = []


def serve(route):
    url = route.request.url
    path = url.removeprefix(origin)
    if not url.startswith(origin) or path not in assets or route.request.method != 'GET':
        requests.append(url)
        return route.abort()
    route.fulfill(body=assets[path], content_type='text/javascript' if path else 'text/html')


script = r"""async () => {
  const {prepareVectorInput}=await import('/vector-artwork.mjs');
  const {flipVectorCopy}=await import('/photo-copy.mjs');
  const encode=value=>new TextEncoder().encode(value);
  const hash=async data=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)),
    b=>b.toString(16).padStart(2,'0')).join('');
  const svg=(x=3)=>'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 39 25">'+
    '<defs><style>.cls-1{fill:#fc246b}</style></defs><title>Drawing</title><g id="Layer">'+
    '<rect x="'+x+'" y="4" width="7" height="11" class="cls-1"/></g></svg>';
  const normalized=prepareVectorInput(encode(svg()));
  const shape=new TextDecoder().decode(normalized.bytes);
  if (shape!=='<svg xmlns="http://www.w3.org/2000/svg" width="39" height="25" viewBox="0 0 39 25">'+
      '<rect x="3" y="4" width="7" height="11" fill="#fc246b"/></svg>')throw Error('Unexpected geometry');
  const bad=[
    svg().replace('viewBox=', 'width="39" viewBox='),
    svg().replace('viewBox=', 'width="39" height="22" viewBox='),
    svg().replace('0 0 39 25','1 1 39 25'),
    svg().replace('0 0 39 25','0 0 4096 4096'),
    svg().replace('fill:#fc246b', 'fill:url(#other)'),
    svg().replace('id="Layer"', 'display="none"'),
    svg(35), svg(1.5),svg().replace('title','image'),
  ];
  for (const text of bad) {
    let refused=false;
    try { prepareVectorInput(encode(text)); } catch { refused=true; }
    if (!refused) throw Error('Unrecognized input was accepted');
  }
  const src='Pictures/Mark.svg',dst='Pictures/Copy.svg';
  const rows=new Map();
  const store=async(path,data)=>rows.set(path,{data,bytes:data.length,sha256:await hash(data),
    acceptedRevision:crypto.randomUUID()+'.1'});
  await store(src,encode(svg()));
  const original=rows.get(src);
  const writes=[];
  const files={
    check(){},version:async path=>rows.get(path),read:async path=>({...rows.get(path),data:rows.get(path).data.slice()}),
    list:async()=>({entries:[...rows].map(([path,row])=>({...row,name:path.split('/').at(-1),directory:false}))}),
    async write(path,blob,previous,{signal}){
      if (path!==dst||previous!==null||blob.type!=='image/svg+xml'||rows.has(path))throw Error('Unexpected write');
      signal.throwIfAborted();
      writes.push(path);
      await store(path,new Uint8Array(await blob.arrayBuffer()));
      return rows.get(path);
    }
  };
  const options={file:'/workspace/'+src,output:'Copy.svg',files,check(){},
    signal:new AbortController().signal,openConflictMirror:async()=>({list:async()=>({entries:[]})})};
  const render=(x,objects=1)=>async(name,buffer)=>{
    if (name!=='Mark.svg'||new TextDecoder().decode(buffer)!==shape)throw Error('Unexpected input');
    return {width:39,height:25,objects,bytes:encode(svg(x))};
  };
  async function refusal(editPhoto,code) {
    try { await flipVectorCopy({...options,editPhoto}); }
    catch (e) { if (e.code===code)return;throw e; }
    throw Error('Unexpected success');
  }
  await refusal(render(3),'photo_failed');
  await refusal(render(29,2),'photo_failed');
  if (writes.length)throw Error('Unexpected early write');
  const result=await flipVectorCopy({...options,editPhoto:render(29)});
  await refusal(render(29),'destination_exists');
  if(writes.length!==1||rows.get(src)!==original||new TextDecoder().decode(rows.get(dst).data)!==svg(29))
    throw Error('Unexpected saved bytes');
  return result;
}"""
with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.environ.get('CHROMIUM'), chromium_sandbox=True)
    try:
        page = browser.new_page(service_workers='block')
        page.route('**/*', serve)
        page.goto(origin)
        result = page.evaluate(script)
        assert result['path'] == '/workspace/Pictures/Copy.svg'
        assert (result['width'], result['height'], result['objects']) == (39, 25, 1)
        assert not requests
        print('PASS responsive SVG, refused inputs, pixel and object checks, single export and collision')
    finally:
        browser.close()
