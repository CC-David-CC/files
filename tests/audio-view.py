"""Offline Files UI test. Pass node_modules and the assembled storage/browser directory."""
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from playwright.sync_api import expect, sync_playwright

modules, storage = (Path(arg).resolve() for arg in sys.argv[1:])
root = Path(__file__).resolve().parents[1]
origin = 'https://files.invalid/'
with tempfile.TemporaryDirectory() as tmp:
    bundle = Path(tmp) / 'files.js'
    subprocess.run([modules/'.bin/esbuild', root/'src/index.mjs', '--bundle', '--format=esm',
                    '--outfile=' + str(bundle)], env={**os.environ,'NODE_PATH':str(modules)}, check=True)
    assets = {'files.js': bundle.read_bytes(), 'files.css': bundle.with_suffix('.css').read_bytes(),
              '': b'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/files.css"><style>body{margin:0;height:100dvh}</style>'}
    for path in storage.rglob('*.mjs'):
        assets[str(path.relative_to(storage))] = path.read_bytes()
blocked = []
def serve(route):
    path = route.request.url.removeprefix(origin)
    if path not in assets or route.request.method != 'GET':
        blocked.append(path)
        return route.abort()
    return route.fulfill(body=assets[path],content_type='text/css' if path.endswith('.css')
                         else 'text/javascript' if path else 'text/html')

def button(scope,name):
    return scope.get_by_role('button',name=name,exact=True)

with sync_playwright() as pw:
    browser = pw.chromium.launch()
    for width in (1100,390):
        errors = []
        page = browser.new_page(viewport={'width':width,'height':780},has_touch=width<500,
                                service_workers='block')
        page.set_default_timeout(4000)
        page.on('pageerror',lambda error: errors.append(str(error)))
        page.context.route('**/*',serve)
        page.goto(origin)
        page.evaluate("""async () => {
          const {mount}=await import('/files.js');
          const {createTemporaryFiles}=await import('/temporary-files.mjs');
          const {files}=createTemporaryFiles(()=>true);
          window.files=files;
          const wav=new Uint8Array(52);
          wav.set([82,73,70,70,44,0,0,0,87,65,86,69,102,109,116,32,16,0,0,0,1,0,2,0,
            68,172,0,0,16,177,2,0,4,0,16,0,100,97,116,97,8,0,0,0]);
          const flac=new Uint8Array(58);
          flac.set([102,76,97,67,128,0,0,34,16,0,16,0]);
          new DataView(flac.buffer).setUint32(18,(44100<<12)|752);
          flac[25]=2;flac.fill(1,26,42);flac.set([255,248],42);
          window.original=await files.write('tone.wav',wav);
          await files.write('tone.flac',new Uint8Array([1,2,3]));
          window.disposed=0;
          const app=mount({files,instanceId:'files',sessionId:'session',authorize:()=>true,
            openFile:file=>{window.opened=file.path;},
            createFFmpeg:()=>({run:({outputName})=>window.hang?new Promise(()=>{}):outputName.endsWith('.flac')?flac:wav,
              dispose(){window.disposed++}})});
          document.body.append(app.element);
          await app.ready;
        }""")
        page.get_by_text('tone.wav',exact=True).click()
        button(page,'Convert').click()
        dialog = page.get_by_role('dialog',name='Convert audio')
        field = dialog.get_by_label('New filename')
        expect(field).to_have_value('tone (1).flac')
        assert dialog.evaluate('(d)=>d.scrollWidth<=d.clientWidth')
        page.evaluate('window.hang=true')
        button(dialog,'Convert').click()
        expect(dialog.get_by_role('progressbar')).to_be_visible()
        button(dialog,'Cancel').click()
        expect(dialog).to_have_count(0)
        assert page.evaluate('window.disposed')==1
        page.evaluate('window.hang=false')
        button(page,'Convert').click()
        field.fill('../escape.flac')
        expect(button(dialog,'Convert')).to_be_disabled()
        field.fill('new.flac')
        # A rapid double-click or a held Enter must not create a file.
        submit = button(dialog,'Convert')
        if width > 500:
            submit.dblclick(delay=90)
        else:
            submit.focus()
            page.keyboard.down('Enter')
            expect(button(dialog,'Save new copy')).to_be_enabled()
            page.keyboard.down('Enter')  # Trusted key repeat on the same control.
            page.keyboard.up('Enter')
        expect(button(dialog,'Save new copy')).to_be_enabled()
        assert page.evaluate("async()=>!(await files.list()).entries.some(e=>e.name==='new.flac')")
        page.evaluate("()=>files.write('new.flac',new Uint8Array([1]))")
        button(dialog,'Save new copy').click()
        expect(dialog.get_by_role('status')).to_contain_text('already in use')
        field.fill('verified.flac')
        page.evaluate("()=>document.querySelector('dialog button:last-child').click()")
        assert page.evaluate("async()=>!(await files.list()).entries.some(e=>e.name==='verified.flac')")
        # A deliberate fresh key saves the selected leaf after the collision.
        # Holding it must not also open a new editor.
        button(dialog,'Save new copy').focus()
        page.keyboard.down('Enter')
        expect(button(dialog,'Open copy')).to_be_enabled()
        page.keyboard.down('Enter')
        page.keyboard.up('Enter')
        assert page.evaluate('window.opened === undefined')
        expect(button(dialog,'Open copy')).to_be_visible()
        expect(page.locator('.webos-files-selected')).to_contain_text('verified.flac')
        button(dialog,'Open copy').press('Enter')
        expect(dialog).to_have_count(0)
        assert page.evaluate("async()=>opened==='verified.flac' && (await files.version('tone.wav')).acceptedRevision===original.acceptedRevision && (await files.read('new.flac')).data.length===1")
        assert not errors, errors
        page.close()
        print('PASS',width,'cancel, filename, collision, explicit save, reveal, pinned open')
    browser.close()
assert not blocked, blocked
