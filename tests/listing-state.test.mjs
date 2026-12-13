import test from 'node:test';
import assert from 'node:assert/strict';
import {createFilesController} from '../src/controller.mjs';
import {listingDisplay} from '../src/listing-state.mjs';

function setup(t, {temporary=false} = {}) {
  const target = {instanceId:'files', sessionId:'fixture'};
  const files = {temporary, check() {}, async list() { return {entries:[]}; }};
  let allowed = true;
  const controller = createFilesController({...target, files, openFile() {}, authorize:() => allowed});
  t.after(() => controller.dispose());
  const execute = (operation = 'list', args = {}) => controller.execute({...target, operation, args}, 'ui');
  const view = (opening=false, pending=false) => listingDisplay(controller.inspect(), opening, pending);
  return {files,execute,view,inspect:controller.inspect,allow:value => {allowed = value;}};
}
const emptyMessage = view => view.i18n.messages['chonky.fileList.nothingToShow'];
const unknownCount = view => view.i18n.messages['chonky.toolbar.unknownFileCount'];

for (const temporary of [false,true]) {
  test('an initial ' + (temporary ? 'tab' : 'account') + ' listing needs confirmation before showing zero', async t => {
    const app = setup(t, {temporary});
    const auth = Promise.withResolvers(), gate = Promise.withResolvers(), start = Promise.withResolvers();
    app.allow(auth.promise);
    app.files.list = async () => { start.resolve(); return gate.promise; };
    const listing = app.execute();
    const initial = app.view(true);
    assert.equal(initial.loading, 'initial');
    assert.equal(initial.totalFileCount, null);
    assert.equal(unknownCount(initial), 'Loading…');
    assert.equal(app.inspect().busy, false);
    auth.resolve(true);
    await start.promise;
    assert.equal(app.inspect().busy, true);
    assert.deepEqual(app.view(true), initial);
    assert.deepEqual(app.inspect().entries, []);
    assert.equal(app.inspect().hasListing, false);
    gate.resolve({entries:[]});
    await listing;
    assert.equal(app.inspect().hasListing, true);
    assert.equal(app.view().loading, undefined);
    assert.equal(app.view().totalFileCount, undefined);
    assert.equal(emptyMessage(app.view()), 'This folder is empty.');
    assert.equal(unknownCount(app.view(false, true)), 'Working…');
  });
}

test('denied, invalid and interrupted initial listings stay unavailable until a successful retry', async t => {
  const app = setup(t);
  let reads = 0;
  app.files.list = async () => {
    if (++reads === 1) return {};
    if (reads === 2) throw Error('Interrupted');
    return {entries:[{name:'Report.txt'}]};
  };
  app.allow(false);
  await assert.rejects(app.execute(), /denied/);
  assert.equal(reads, 0);
  assert.equal(unknownCount(app.view()), 'Unavailable');
  app.allow(true);
  for (const failure of [/Invalid account listing/, /Interrupted/]) {
    await assert.rejects(app.execute(), failure);
    assert.equal(app.view().totalFileCount, null);
    assert.match(emptyMessage(app.view()), /Could not load.*Refresh/);
    assert.equal(app.inspect().hasListing, false);
  }
  await app.execute();
  assert.deepEqual(app.inspect().entries, [{name:'Report.txt',path:'Report.txt'}]);
  // Chonky uses this fallback only when it hides all the real rows.
  assert.match(emptyMessage(app.view()), /No matches.*filter/);
  assert.equal(app.view().totalFileCount, undefined);
  assert.equal(app.inspect().error, '');
});

test('an explicit failed reload of an empty folder differs from an interrupted background hint', async t => {
  const app = setup(t);
  await app.execute();
  app.files.list = async () => { throw Error('offline'); };
  await assert.rejects(app.execute('list', {ifIdle:true}), /offline/);
  assert.equal(app.inspect().hasListing, true);
  const gate = Promise.withResolvers(), start = Promise.withResolvers();
  app.files.list = () => { start.resolve(); return gate.promise; };
  const reload = app.execute();
  await start.promise;
  assert.equal(unknownCount(app.view()), 'Working…');
  assert.equal(app.view().totalFileCount, null);
  gate.reject(Error('offline'));
  await assert.rejects(reload, /offline/);
  assert.equal(app.inspect().error, 'offline');
  assert.equal(unknownCount(app.view()), 'Unavailable');
});

test('a failed foreground refresh retains real rows and never invents an empty folder', async t => {
  const app = setup(t);
  app.files.list = async () => ({entries:[{name:'Notes'}]});
  await app.execute();
  const rows = app.inspect().entries;
  app.files.list = async () => { throw Error('offline'); };
  await assert.rejects(app.execute(), /offline/);
  assert.deepEqual(app.inspect().entries, rows);
  assert.equal(app.inspect().hasListing, true);
  assert.equal(app.view().totalFileCount, undefined);
  assert.equal(app.inspect().error, 'offline');
});

test('retry advice uses the theme text color and leaves room for transient phone notifications', async () => {
  const { readFile } = await import('node:fs/promises');
  const css = await readFile(new URL('../src/style.css', import.meta.url), 'utf8');
  assert.match(css, /\.webos-files \.chonky-fileListEmptyContent\s*\{[^}]*color:\s*var\(--files-text\)/);
  assert.match(css, /body:has\(#feedback:not\(:empty\)\) \.webos-files-status\s*\{[^}]*padding-bottom:\s*3\.5rem/);
});
