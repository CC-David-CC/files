import test from 'node:test';
import assert from 'node:assert/strict';
import {documentQuery,findDocuments,descriptor} from '../src/open-document.mjs';

const filename='Meeting notes.docx',a='Documents/A/'+filename,b='Documents/B/'+filename;
const data=(path)=>({sha256:'a'.repeat(64),acceptedRevision:'12345678-1111-1111-1111-123456789abc.'+(path===a?1:2)});
function fixture(paths) {
  const reads=[],entries=paths.map(path=>({path,directory:false}));
  const files={async inventory(){return {entries:[...entries],complete:true};},async version(path){reads.push(path);return data(path);}};
  return {files,reads,entries};
}
test('the exact filename or absolute workspace path identifies a supported app',()=>{
  assert.equal(descriptor.id,'open_document');
  assert.deepEqual(descriptor.parameters.required,['file']);
  for(const [ext,id] of Object.entries({docx:'wordcraft',xlsx:'gridcraft',pptx:'deckcraft',pdf:'pdfcraft',sc:'solidcraft',dxf:'cadcraft'})){
    const name="O'Brien “Guide”."+ext.toUpperCase();
    assert.deepEqual(documentQuery(name),{app:id,name,path:null});
    assert.equal(documentQuery('/workspace/Dept A/'+name).path,'Dept A/'+name);
  }
  for(const file of [undefined,{},'',1,'path/file.docx','/etc/a.docx','/workspace/../a.pdf','/workspace//a.pdf',
    '/workspace/dir /a.docx','/workspace/.dir/a.docx','A\\x.docx','a.pdf\u202eX.docx','A\n.docx','a.txt',
    'a.docx ','constructor','a.toString','/workspace/'+'a'.repeat(2048)+'.dxf'])
    assert.throws(()=>documentQuery(file));
});
test('exact absolute paths still disclose ambiguity and never collapse identical contents',async()=>{
  const {files,reads}=fixture([b,'Secrets/private.pdf',a,'Documents/C/Meeting notes copy.docx']);
  const lookup=await findDocuments(files,documentQuery('/workspace/'+a),()=>{});
  assert.deepEqual(lookup.rows.map(item=>item.path),[a,b]);
  assert.deepEqual(reads,[a,b]);
  assert.equal(lookup.rows[0].sha256,lookup.rows[1].sha256);
  assert.notEqual(lookup.rows[0].acceptedRevision,lookup.rows[1].acceptedRevision);
  await lookup.verify(()=>{});
  assert.deepEqual(reads,[a,b]);
  await assert.rejects(findDocuments(files,documentQuery('/workspace/Gone/'+filename),()=>{}),/No saved file/);
  await assert.rejects(findDocuments(files,documentQuery('meeting notes.docx'),()=>{}),/No saved file/);
});
test('no incomplete, unsafe, oversized, duplicate or unversioned result can silently appear unique',async()=>{
  const {files}=fixture([a]);
  const row={path:a,directory:false};
  for(const entries of [undefined,[row,row],[row,{path:'../'+filename,directory:false}],
    [row,{path:'Other/'+filename,directory:null}],Array.from({length:9},(_,i)=>({path:i+'/'+filename,directory:false}))]){
    await assert.rejects(findDocuments({...files,inventory:async()=>({complete:true,entries})},documentQuery(filename),()=>{}));
  }
  await assert.rejects(findDocuments({...files,inventory:async()=>({complete:false,entries:[row]})},documentQuery(filename),()=>{}));
  for(const version of [{},{...data(a),acceptedRevision:null},{...data(a),sha256:'not a digest'}]){
    await assert.rejects(findDocuments({...files,version:async()=>version},documentQuery(filename),()=>{}));
  }
});
test('recheck membership before dispatch and preserve revocation during search',async()=>{
  const {files,entries}=fixture([a]);
  const lookup=await findDocuments(files,documentQuery(filename),()=>{});
  assert.equal(lookup.rows.length,1);
  entries.push({path:b,directory:false});
  await assert.rejects(lookup.verify(()=>{}));
  const controller=new AbortController();
  let reads=0;
  await assert.rejects(findDocuments({...files,version:async path=>{
    reads++;controller.abort();return data(path);
  }},documentQuery(filename),()=>controller.signal.throwIfAborted()),{name:'AbortError'});
  assert.equal(reads,1);
});

test('equal presentation names retain both paths and reject a folder change before opening',async()=>{
  const left='Shipments/Week 1/Report.pptx',right='Shipments/Week 2/Report.pptx';
  const {files,entries}=fixture([right,'Shipments/Week 2/Report.xlsx',left]);
  const request=documentQuery('/workspace/'+left);
  assert.equal(request.app,'deckcraft');
  const lookup=await findDocuments(files,request,()=>{});
  assert.deepEqual(lookup.rows.map(row=>row.path),[left,right]);
  await lookup.verify(()=>{});
  entries.push({path:'Shipments/Week 3/Report.pptx',directory:false});
  await assert.rejects(lookup.verify(()=>{}),/Choose the saved document/);
});

test('a SolidCraft choice cannot move to a different folder or a replacement part',async()=>{
  const a='Parts/Old/Plate.sc',b='Parts/New/Plate.sc';
  const {files,entries}=fixture([a,b,'Parts/Plate.dxf']);
  const query=documentQuery('/workspace/'+a);
  assert.equal(query.app,'solidcraft');
  const result=await findDocuments(files,query,()=>{});
  assert.deepEqual(result.rows.map(row=>row.path),[b,a]);
  await result.verify(()=>{});
  entries.push({path:'Another/Plate.sc',directory:false});
  await assert.rejects(result.verify(()=>{}),/Choose the saved document/);
});
