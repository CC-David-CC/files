import assert from 'node:assert/strict';
import {test} from 'node:test';
import {reviewedFiles} from '../src/reviewed-files.mjs';

const folder = (...names) => ({directory:'Notes',hasListing:true,revision:4,
  entries:names.map(name=>({name,path:'Notes/'+name,directory:false,sha256:'secret',data:'private'}))});
const target = name => ({path:'Notes/'+name,revision:4});

test('only the most recent filtered page can supply a reviewed path', () => {
  const review=reviewedFiles(), state=folder('Lantern.txt','Other.txt','Lantern.xlsx');
  const page=review.inspect(state,{query:'Lantern'});
  assert.deepEqual(page,{directory:'Notes',revision:4,total:2,entries:[
    {name:'Lantern.txt',path:'Notes/Lantern.txt',directory:false},
    {name:'Lantern.xlsx',path:'Notes/Lantern.xlsx',directory:false}]});
  assert.throws(()=>review.validate(state,target('Other.txt')),/Inspect/);
  review.validate(state,target('Lantern.txt'),true);
  assert.throws(()=>review.validate(state,target('Lantern.xlsx'),true),/plain/);
  review.validate(state,target('Lantern.xlsx')); // existing non-chat reviews
  assert.throws(()=>review.validate({...state,revision:5},target('Lantern.txt')),/Inspect/);
  assert.throws(()=>review.validate({...state,directory:'Other'},target('Lantern.txt')),/Inspect/);
  review.inspect(state,{query:'other'});
  assert.throws(()=>review.validate(state,target('Lantern.txt')),/Inspect/);
  assert.throws(()=>review.validate(state,{...target('Other.txt'),confirm:true}),/Supply/);
});

test('hidden by limit, direction controls and folders cannot be opened', () => {
  const review=reviewedFiles(), state=folder('Folder','Spoof\u202E.txt',...Array.from({length:55},(_,i)=>i+'.txt'));
  state.entries[0].directory=true;
  const result=review.inspect(state,{});
  assert.equal(result.entries.length,50);
  assert.equal(result.total,56);
  assert.equal(JSON.stringify(result).includes('Spoof'),false);
  for(const name of ['Folder','Spoof\u202E.txt','49.txt']) assert.throws(()=>review.validate(state,target(name)),/Inspect/);
  assert.throws(()=>review.inspect(state,{query:'a'.repeat(121)}),/filter/);
  assert.throws(()=>review.validate(state,target('1.txt')),/Inspect/);
});
