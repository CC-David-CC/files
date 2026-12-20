import assert from 'node:assert/strict';
import test from 'node:test';
import {createFilesController} from '../src/controller.mjs';
import {createFileSearch, pageSize} from '../src/search.mjs';

const first = 'Documents/Project Alder/Current/Field Note.docx';
const second = 'Documents/Project Beech/Current/Field Note.docx';
const stamp = i => ({sha256:'a'.repeat(64),acceptedRevision:'11111111-1111-1111-1111-111111111111.' + i});
const folder = path => path.slice(0, Math.max(0,path.lastIndexOf('/')));
async function setup(t, paths = [first,second,'Documents/Field Note budget.xlsx','Résumé.txt']) {
  const records = new Map(paths.map((path,i) => [path,stamp(i+1)]));
  const log = [], abort = new AbortController(), request = new AbortController();
  const ids = {instanceId:'left', sessionId:'synthetic'};
  const options = {
    valid:true, allowed:true,
    async authorize(authority, target) {
      assert.equal(authority, 'own');
      assert.equal(target.sessionId,ids.sessionId);
      assert.equal(target.instanceId,ids.instanceId);
      return options.allowed;
    },
  };
  const files = {
    check(){ if (!options.valid) throw Error('Account changed'); },
    async list(directory) {
      log.push(['list',directory]);
      return {entries:[...records.keys()].filter(p=>folder(p)===directory)
        .map(path=>({name:path.split('/').at(-1),directory:false}))};
    },
    async inventory() {
      log.push(['inventory']);
      return {complete:true,entries:[...records.keys()].map(path=>({path,directory:false}))
        .concat({path:'Field Note',directory:true})};
    },
    async version(path){ log.push(['version',path]); return records.get(path); },
    async read(path){ log.push(['read',path]); return {...records.get(path),data:new Blob(['synthetic'])}; },
  };
  const base = {...ids,files,authority:'own',authorize:options.authorize,signal:abort.signal};
  const controller = createFilesController({...base, openFile:async file=>{log.push(['open',file.path]);}});
  t.after(()=>{abort.abort();controller.dispose();});
  const execute = (operation,args,review)=>controller.execute({...ids,operation,args},'own',review);
  await execute('list',{path:'Documents'});
  log.length=0;
  const search = createFileSearch({...base, controller, execute});
  return {files,controller,execute,log,options,records,request,abort,
    find:(name,local=false,start=0)=>search({name,local,start},request.signal)};
}

test('case-insensitive full paths distinguish duplicate names and same-named parent folders',async t=>{
  const {find,controller,execute,log}=await setup(t);
  const {choices}=await find('fIelD NoTE.DoCX');
  assert.deepEqual(choices.map(c=>c.folder),[folder(first),folder(second)]);
  const exact=await choices[1].select();
  assert.equal(controller.inspect().directory,folder(second));
  assert.equal(exact.path,second);
  assert.deepEqual(log,[['inventory'],['version',first],['version',second],['version',second],['list',folder(second)]]);
  assert.equal((await execute('open',exact)).status,'opened');
  assert.deepEqual(log.at(-1),['open',second]);
});
test('folder scope uses only direct child names, root search supports Unicode and empty matches',async t=>{
  const {find,log,controller}=await setup(t);
  assert.equal((await find('field',true)).total,1);
  assert.equal((await find('project',true)).total,0);
  assert.equal(log.some(([name])=>name==='inventory'),false);
  assert.equal((await find('Project Alder')).total,0);
  const root=await find('RE\u0301SUME\u0301');
  assert.equal(root.total,1);
  assert.equal((await root.choices[0].select()).path,'Résumé.txt');
  assert.equal(controller.inspect().directory,'');
});
test('page boundaries cap metadata reads and no search reads content',async t=>{
  const {find,log}=await setup(t, Array.from({length:pageSize+3},(_,i)=>'Entry '+i));
  const all=await find('entry'), next=await find('entry',false,pageSize);
  assert.equal(all.total,pageSize+3);
  assert.equal(all.choices.length,pageSize);
  assert.equal(next.choices.length,3);
  assert.equal(log.filter(([n])=>n==='version').length,pageSize+3);
  assert.equal(log.some(([n])=>n==='read'),false);
  await assert.rejects(find(' '));
  await assert.rejects(find('Entry',false,-1));
});
test('incomplete inventory is distinct from no matches, no unsafe or missing version is selectable',async t=>{
  const {find,files,log}=await setup(t,['../bad.txt','.hidden/bad.txt','\u202ebad.txt','bad\\name.txt']);
  assert.equal((await find('bad')).total,0);
  files.inventory=async()=>({complete:false,entries:[]});
  assert.deepEqual(await find('name'),{limited:true});
  files.inventory=async()=>({entries:[]});
  await assert.rejects(find('name'));
  files.inventory=async()=>({complete:true,entries:[{path:'Title',directory:false}]});
  files.version=async()=>({sha256:'a'.repeat(64)});
  await assert.rejects(find('title'));
  assert.deepEqual(log,[['inventory']]);
  assert.equal(createFileSearch({files:{temporary:true}}),undefined);
});
for (const cause of ['revision','same bytes','delete','folder','owner','denied','abort','closed']) {
  test('selection refuses changes after search — '+cause,async t=>{
    const {find,log,records,controller,execute,options,abort,request}=await setup(t);
    const choice=(await find('note.docx')).choices[1];
    if (cause==='revision') records.set(second,{...stamp(2),sha256:'b'.repeat(64)});
    if (cause==='same bytes') records.set(second,stamp(55));
    if (cause==='delete') records.delete(second);
    if (cause==='folder') await execute('list',{path:'Documents/Alternate'});
    if (cause==='owner') options.valid=false;
    if (cause==='denied') options.allowed=false;
    if (cause==='abort') request.abort();
    if (cause==='closed') abort.abort();
    await assert.rejects(choice.select());
    assert.notEqual(controller.inspect().directory,folder(second));
    assert.ok(!log.some(([op])=>op==='read'||op==='open'));
  });
}
test('a dismissed search cannot change folders after a slow listing completes',async t=>{
  const {files,find,controller,request}=await setup(t);
  const choice=(await find('note.docx')).choices[0];
  const begin=Promise.withResolvers(), wait=Promise.withResolvers();
  files.list=async()=>{begin.resolve();return wait.promise;};
  const task=choice.select();
  await begin.promise;
  request.abort();
  wait.resolve({entries:[{name:'Field Note.docx',directory:false}]});
  await assert.rejects(task);
  assert.equal(controller.inspect().directory,'Documents');
});
test('opening a selected result refuses a later same-byte replacement',async t=>{
  const {find,execute,records,log}=await setup(t);
  const selected=await (await find('note.docx')).choices[0].select();
  records.set(first,stamp(99));
  await assert.rejects(execute('open',selected),/file changed/);
  assert.ok(!log.some(([op])=>op==='read'||op==='open'));
});
