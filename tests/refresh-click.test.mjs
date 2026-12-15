import test from 'node:test';
import assert from 'node:assert/strict';
import {rowGesture, retryOpenStatus} from '../src/listing-state.mjs';

const ready = {revision: 4, busy: false};
const busy = {revision: 5, busy: true};
const updated = {revision: 7, busy: false};

test('busy clicks and Enter expose no target or deferred operation', () => {
  for (const detail of [0,1,2]) {
    for (const [rendered,current,pending] of [
      [ready,ready,true], [busy,busy,false], [ready,busy,false],
      [busy,updated,false], [ready,updated,false], [ready,{...ready,disposed:true},false]
    ]) assert.deepEqual(rowGesture(rendered,current,pending,detail,4), {blocked:true,firstRevision:null});
  }
  assert.match(retryOpenStatus(true), /busy.*Nothing opened/);
  assert.match(retryOpenStatus(false), /Ready.*again/);
});

test('a second click across an intervening refresh cannot open the new row', () => {
  for (const view of [busy,ready]) {
    const first = rowGesture(view,view,false,1,null);
    assert.equal(rowGesture(updated,updated,false,2,first.firstRevision).blocked,true);
  }
  const retry = rowGesture(updated,updated,false,1,null);
  assert.deepEqual(retry, {blocked:false, firstRevision:7});
  assert.equal(rowGesture(updated,updated,false,2,retry.firstRevision).blocked,false);
  assert.equal(rowGesture(updated,updated,false,0,null).blocked,false);
});
