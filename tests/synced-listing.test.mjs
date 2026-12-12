import test from 'node:test';
import assert from 'node:assert/strict';
import {watchSyncedFiles} from '../src/controller.mjs';

const view = {directory:'Documents', entries:[]};
const saved = {name:'Meeting.calc.json', status:'synced', version:'1'};
const mirror = {directory:view.directory, entries:[saved]};

test('one fresh listing after a save completes, never one per notification', () => {
  const needsList = watchSyncedFiles();
  assert.equal(needsList(view, {...mirror, entries:[{...saved, status:'pending'}]}), false);
  assert.equal(needsList(view, mirror), true);
  assert.equal(needsList(view, mirror), false);
  assert.equal(needsList(view, {...mirror, entries:[{...saved,version:'2'}]}), true);
});

test('busy, closed and unrelated folders cannot trigger a listing', () => {
  const needsList = watchSyncedFiles();
  for (const change of [{busy:true},{disposed:true},{directory:'Pictures'}]) {
    assert.equal(needsList({...view,...change}, mirror), false);
  }
  assert.equal(needsList(view, mirror), true);
});

test('no refresh for a pending write, conflict, deletion or an already displayed file', () => {
  const needsList = watchSyncedFiles();
  for (const change of [{status:'pending'},{status:'conflict'},{deleted:true},{directory:true}]) {
    assert.equal(needsList(view, {...mirror,entries:[{...saved,...change}]}), false);
  }
  assert.equal(needsList({...view,entries:[saved]},mirror), false);
  assert.equal(needsList(view,mirror), false);
});

test('a new batch of files needs one listing and can be observed again after navigation', () => {
  const needsList = watchSyncedFiles();
  const added = {...mirror,entries:[saved,{...saved,name:'Second.calc.json'}]};
  assert.equal(needsList(view,added),true);
  assert.equal(needsList(view,added),false);
  assert.equal(needsList({directory:'',entries:[]},{directory:'',entries:[]}),false);
  assert.equal(needsList(view,added),true);
});
