"""Run against a disposable SQLite loopback Desktop only. Device sharing is simulated."""

import argparse
import contextlib
import hashlib
import json
import mimetypes
import os
import re
import secrets
import signal
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import Error as BrowserError
from playwright.sync_api import expect, sync_playwright


def button(area, name):
    return area.get_by_role("button", name=name, exact=True)


def run(browser, origin, site, out, mode, width):
    assert (
        urlsplit(origin).hostname == "127.0.0.1" and urlsplit(origin).scheme == "http"
    )
    mobile = width < 850
    spec = f"{mode}-{width}"
    dest = out / spec
    dest.mkdir(parents=True, exist_ok=True)
    contexts = []
    data = b"This is the signed workshop note.\n"
    other = b"Recipient draft.\n"
    name = "Orchard note.txt"
    logs = {
        "passed": False,
        "browser": browser.version,
        "errors": [],
        "failures": [],
        "console": [],
        "checks": [],
        "external": [],
        "downloads": [],
        "viewer": [],
    }
    root = site / "assets/desktop"
    app = next(
        a
        for a in json.loads((root / "apps.json").read_bytes())["apps"]
        if a["id"] == "files"
    )
    logs["bundle"] = app["bundleSHA256"]
    assets = {"assets/desktop/apps.json"}
    for k, v in app["files"].items():
        path = Path(app["path"]).parent / k
        assert hashlib.sha256((site / path).read_bytes()).hexdigest() == v["sha256"]
        assets.add(path.as_posix())

    def click(x):
        if mobile:
            x.tap()
        else:
            x.click()

    def shot(p, label):
        p.screenshot(
            path=dest / f"{label}.png",
            mask=[p.locator(".panel .account,.account-form,#feedback")],
        )

    def open_page():
        ctx = browser.new_context(
            viewport={"width": width, "height": 844 if mobile else 810},
            has_touch=mobile,
            is_mobile=mobile,
            service_workers="block",
            accept_downloads=True,
        )
        contexts.append(ctx)
        p = ctx.new_page()
        p.set_default_timeout(13000)

        def routed(r):
            address = urlsplit(r.request.url)
            key = address.path.lstrip("/")
            if not r.request.url.startswith(origin + "/"):
                logs["external"].append(address.hostname)
                return r.abort()
            if key in assets:
                logs["viewer"].append(key)
                return r.fulfill(
                    path=site / key,
                    headers={
                        "Cross-Origin-Opener-Policy": "same-origin",
                        "Cross-Origin-Embedder-Policy": "require-corp",
                        "X-Content-Type-Options": "nosniff",
                    },
                    content_type=mimetypes.guess_type(key)[0],
                )
            r.continue_()

        def capture(r):
            if r.status < 400:
                return
            path = urlsplit(r.url).path
            item = [r.status, path]
            if path == "/gateway/use":
                req = r.request.post_data_json
                item.extend(
                    [req.get("resource"), req.get("operation"), req.get("path")]
                )
            logs["failures"].append(item)

        ctx.route("**/*", routed)
        p.on("pageerror", lambda e: logs["errors"].append(str(e)[:130]))
        p.on("response", capture)
        p.on("download", lambda d: logs["downloads"].append(d.suggested_filename))
        p.on(
            "console",
            lambda m: (
                logs["console"].append(m.text[:130]) if m.type == "error" else None
            ),
        )
        # Never delegate to the operating system, even on a mobile machine.
        p.add_init_script("""
   // Respect Desktop's saved preference and avoid starting live maps on the fixture.
   localStorage.setItem('webos:guest-weather-maps-dismissed', '1');
   window.testCopies=[];
   window.mode='unsupported';
   Object.defineProperties(navigator,{
    canShare:{get:()=>mode==='unsupported'?undefined:()=>mode!=='wrong-type'},
    share:{get:()=>mode==='unsupported'?undefined:async args=>{
     if (!navigator.userActivation.isActive)throw Error('No active user gesture');
     const file=args.files[0];
     if(mode==='cancel')throw new DOMException('Cancelled','AbortError');
     if(mode==='blocked')throw new DOMException('Unavailable','NotAllowedError');
     testCopies.push([file.name,await file.text(),file.type,Object.keys(args)]);
    }}
   });
  """)
        p.goto(origin + "/")
        p.locator(".panel .app-menu-button").first.wait_for(timeout=20000)
        adapter = p.evaluate(
            """()=>{const gl=document.createElement('canvas').getContext('webgl2');const name=gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL);gl.getExtension('WEBGL_lose_context')?.loseContext();return name}"""
        )
        logs["renderer"] = adapter
        assert (
            not re.search(r"SwiftShader|llvmpipe|softpipe", adapter, re.IGNORECASE)
            if mode == "gpu"
            else "SwiftShader" in adapter
        )
        return p

    def show(p):
        click(p.locator(".panel .app-menu-button").first)
        for depth, label in enumerate(["System Tools", "Files"]):
            item = p.locator(f'.menu-pane[data-depth="{depth}"]').get_by_role(
                "menuitem", name=label, exact=True
            )
            if mobile:
                item.tap()
            else:
                item.press("Enter")
        w = p.locator(".window:has(.webos-files)")
        button(w, "Upload").wait_for(timeout=16000)
        idle(w)
        return w

    def idle(w):
        expect(w.locator(".webos-files-browser")).to_have_attribute(
            "aria-busy", "false", timeout=16000
        )

    def close(w):
        click(w.locator(':scope > .window-caption button[aria-label="Close"]'))
        w.wait_for(state="detached")

    def user():
        return "p" + secrets.token_hex(5), secrets.token_hex(13)

    def account(p, u, create=True):
        label = "Register" if create else "Sign in"
        click(p.locator(".panel .account").first)
        click(button(p, label))
        f = p.locator("form.account-form")
        f.locator("input[name=username]").fill(u[0])
        f.locator("input[name=password]").fill(u[1])
        if create:
            f.locator("input[name=confirmation]").fill(u[1])
        click(button(f, label))
        expect(p.locator(".panel .account").first).to_contain_text(u[0], timeout=16000)

    def upload(w, payload, filename=name, conflict=False):
        with w.page.expect_file_chooser() as fc:
            click(button(w, "Upload"))
        fc.value.set_files(
            {"name": filename, "mimeType": "text/plain", "buffer": payload}
        )
        if conflict:
            expect(button(w, "Save a separate copy…")).to_be_visible()
        else:
            expect(w.get_by_text(filename, exact=True)).to_be_visible()
        idle(w)

    def select(w, filename=name):
        click(w.get_by_text(filename, exact=True))
        expect(button(w, "Share a copy")).to_be_enabled()

    def request(w):
        if mobile:
            click(button(w, "Share a copy"))
        else:
            button(w, "Share a copy").press("Enter")
        d = w.page.get_by_role("dialog", name="Share a copy of " + name + "?")
        expect(d).to_be_visible()
        expect(d).to_contain_text("cannot recall")
        expect(button(d, "Cancel")).to_be_focused()
        return d

    def download(p, dialog, filename=name):
        with p.expect_download(timeout=15000) as transferred:
            click(button(dialog, "Download copy"))
        result = transferred.value
        assert result.suggested_filename == filename
        content = result.path().read_bytes()
        result.delete()
        return content

    try:
        sender, recipient = user(), user()
        p = open_page()
        started = time.monotonic()
        w = show(p)
        click(w.get_by_text("Documents", exact=True))
        expect(button(w, "Share a copy")).to_be_disabled()
        upload(w, data)
        select(w)
        shot(p, "guest")
        d = request(w)
        shot(p, "fallback")
        expect(button(d, "Download copy")).to_be_in_viewport(ratio=1)
        p.keyboard.press("Escape")
        expect(d).to_have_count(0)
        assert not logs["downloads"] and not p.evaluate(
            "()=>codiDesktopCommands.list().some(x=>x.id==='review-share')"
        )
        logs["checks"].append("Guest cancellation without command")
        logs["firstTaskSeconds"] = round(time.monotonic() - started, 2)
        assert logs["firstTaskSeconds"] < 60
        if not mobile:
            w.get_by_text(name, exact=True).click(button="right")
            p.get_by_role("menuitem", name="Share a copy", exact=True).click()
            modal = p.get_by_role("dialog", name="Share a copy of " + name + "?")
            expect(button(modal, "Cancel")).to_be_focused()
            p.keyboard.press("Enter")
            expect(modal).to_have_count(0)
            assert not logs["downloads"]
            logs["checks"].append("Context menu and keyboard cancellation")
        close(w)
        account(p, sender)
        w = show(p)
        expect(w.get_by_text(name, exact=True)).to_be_visible()
        select(w)
        exported = download(p, request(w))
        assert exported == data
        logs["checks"].append("Promoted guest and exported exact snapshot")
        idle(w)
        q = open_page()
        account(q, recipient)
        r = show(q)
        expect(r.get_by_text(name, exact=True)).to_have_count(0)
        upload(r, other)
        upload(r, exported, conflict=True)
        shot(q, "collision")
        resolve = button(r, "Save a separate copy…")
        expect(resolve).to_be_in_viewport(ratio=1)
        click(resolve)
        copy = q.get_by_role("dialog", name="Save a separate copy")
        expect(copy.get_by_role("textbox")).to_have_value("Orchard note (copy).txt")
        click(button(copy, "Cancel"))
        expect(r.get_by_text("Orchard note (copy).txt", exact=True)).to_have_count(0)
        upload(r, exported, conflict=True)
        click(resolve)
        field = copy.get_by_role("textbox")
        for invalid_name in ["../other.txt", name]:
            field.fill(invalid_name)
            click(button(copy, "Save copy"))
            expect(copy).to_be_visible()
            assert field.evaluate("e=>!e.validity.valid")
        field.fill("Orchard note (copy).txt")
        click(button(copy, "Save copy"))
        expect(r.get_by_text("Orchard note (copy).txt", exact=True)).to_be_visible()
        logs["checks"].append("Collision cancelled and confirmed under another name")

        def verify(w, filename, contents):
            idle(w)
            select(w, filename)
            with w.page.expect_download() as received:
                click(button(w, "Download"))
            f = received.value
            assert (
                f.suggested_filename == filename and f.path().read_bytes() == contents
            )
            f.delete()

        verify(r, name, other)
        verify(r, "Orchard note (copy).txt", data)
        close(r)
        q.context.close()
        q = open_page()
        account(q, recipient, False)
        r = show(q)
        verify(r, name, other)
        verify(r, "Orchard note (copy).txt", data)
        logs["checks"].append("Downloaded both exact files after new sign-in")
        close(r)
        q.context.close()
        idle(w)

        def inspect():
            return p.evaluate(
                """async file=>{
    const entry=codiDesktopCommands.list().find(x=>x.appId==='files'&&x.id==='inspect-folder');
    const result=await codiDesktopCommands.execute({windowId:entry.windowId,command:entry.id,args:{query:file}});
    if(result.total!==1||result.entries[0].name!==file)throw Error('Unexpected file search result.');
    return {path:result.entries[0].path,revision:result.revision};
   }""",
                name,
            )

        def command(args):
            p.evaluate(
                """args=>{
    const entry=codiDesktopCommands.list().find(x=>x.appId==='files'&&x.id==='review-share');
    window.reply=codiDesktopCommands.execute({windowId:entry.windowId,command:entry.id,args}).catch(()=>({refused:true}));
   }""",
                args,
            )

        def result():
            return p.evaluate("reply")

        token = inspect()
        for invalid in [
            dict(token, recipient="anyone"),
            dict(token, path="../File.txt"),
            dict(token, path="Documents"),
        ]:
            command(invalid)
            assert result() == {"refused": True}
        command(token)
        review = p.get_by_role("dialog", name="Share a copy of " + name + "?")
        expect(review).to_contain_text("An app command requested this copy")
        click(button(review, "Cancel"))
        assert result() == {"status": "cancelled"}
        command(token)
        assert result() == {"refused": True}
        logs["checks"].append("Rejected invalid and stale commands with no prompt")
        command(inspect())
        assert download(p, review) == data
        assert result() == {"status": "download-started"}
        logs["checks"].append("Reviewed command download and no bytes in response")
        count = len(logs["downloads"])
        for mode2 in ["blocked", "wrong-type", "cancel", "hand-off"]:
            p.evaluate("value=>window.mode=value", mode2)
            command(inspect())
            expect(review).to_contain_text("An app command requested this copy")
            click(button(review, "Prepare copy"))
            if mode2 != "wrong-type":
                expect(button(review, "Choose app…")).to_be_visible()
                click(button(review, "Choose app…"))
            if mode2 in ["blocked", "wrong-type"]:
                expect(button(review, "Download copy")).to_be_visible()
                click(button(review, "Cancel"))
            submitted = result()
            assert submitted == {
                "status": "handed-off" if mode2 == "hand-off" else "cancelled"
            }, submitted
            assert len(logs["downloads"]) == count
        assert p.evaluate("testCopies") == [
            [name, data.decode(), "text/plain", ["files"]]
        ]
        logs["checks"].append(
            "User activation, file-only handoff, cancellation and unsupported type"
        )
        close(w)
        w = show(p)
        expect(w.get_by_text("Orchard note (copy).txt", exact=True)).to_have_count(0)
        verify(w, name, data)
        d = request(w)
        expect(button(d, "Choose app…")).to_be_visible()
        click(button(d, "Choose app…"))
        expect(w.locator(".webos-files-status")).to_contain_text(
            "Copy handed to this device"
        )
        assert len(p.evaluate("testCopies")) == 2
        logs["checks"].append("Toolbar handoff with simulated device")
        p.evaluate("window.mode='unsupported'")
        count = len(logs["downloads"])
        d = request(w)
        second = open_page()
        account(second, sender, False)
        concurrent = show(second)
        select(concurrent)
        click(button(concurrent, "Rename"))
        rename = second.get_by_role("dialog", name="Rename " + name)
        rename.get_by_role("textbox").fill("Original.txt")
        click(button(rename, "Rename"))
        expect(concurrent.get_by_text("Original.txt", exact=True)).to_be_visible()
        idle(concurrent)
        upload(concurrent, b"Changed after confirmation opened.\n")
        click(button(d, "Download copy"))
        expect(w.locator(".webos-files-status")).to_contain_text("This file changed")
        assert len(logs["downloads"]) == count
        close(concurrent)
        second.context.close()
        logs["checks"].append(
            "Refused changed content from another session during review"
        )
        close(w)
        click(p.locator(".panel .account").first)
        click(button(p, "Sign out"))
        expect(p.locator(".panel .account").first).to_contain_text("Anon")
        w = show(p)
        expect(w.get_by_text(name, exact=True)).to_have_count(0)
        logs["checks"].append("No implicit file grant or guest access after sign-out")
        assert all(
            item
            in [
                [409, "/gateway/upload"],
                [404, "/gateway/use", "my-files", "version", "WebOS Settings.json"],
            ]
            for item in logs["failures"]
        )
        assert logs["failures"].count([409, "/gateway/upload"]) == 2
        assert not logs["errors"] and not logs["external"]
        assert all(
            text.startswith(
                "Failed to load resource: the server responded with a status of "
            )
            for text in logs["console"]
        )
        logs["passed"] = True
    finally:
        if not logs["passed"]:
            for idx, c in enumerate(contexts):
                if c.pages:
                    with contextlib.suppress(BrowserError):
                        shot(c.pages[0], f"problem{idx}")
        for c in contexts:
            c.close()
        (dest / "report.json").write_text(json.dumps(logs, indent=2))
        print(
            spec,
            logs["passed"],
            len(logs["checks"]),
            logs["failures"][-4:],
            logs["errors"][-2:],
            flush=True,
        )


@contextlib.contextmanager
def development(args):
    # Only run the parent's development SQLite server with throwaway account state.
    env = {
        key: os.environ[key]
        for key in (
            "PATH",
            "HOME",
            "PYTHONPATH",
            "ROOT",
            "R",
            "TMPDIR",
            "UV_OFFLINE",
            "GIT_OPTIONAL_LOCKS",
        )
        if key in os.environ
    }
    with tempfile.TemporaryDirectory() as local:
        state = Path(local) / "account-state"
        process = subprocess.Popen(
            [
                args.python,
                "-B",
                args.server,
                "--private-root",
                state,
                "--public-root",
                args.viewer.resolve(),
                "--port",
                "0",
            ],
            stdout=subprocess.PIPE,
            text=True,
            env=env,
            start_new_session=True,
        )
        try:
            info = json.loads(process.stdout.readline())
            if info.get("scope") != "development-only" or not re.fullmatch(
                r"http://127\.0\.0\.1:[0-9]+", info["origin"]
            ):
                raise ValueError("Expected the loopback development server.")
            yield info["origin"]
        finally:
            if process.poll() is None:
                os.killpg(process.pid, signal.SIGTERM)
            process.wait(timeout=15)
    assert not state.exists()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--viewer", type=Path, required=True, help="WebOS Desktop development viewer"
    )
    parser.add_argument(
        "--server", type=Path, required=True, help="WebOS scripts/run_development.py"
    )
    parser.add_argument(
        "--python",
        default=sys.executable,
        help="Python or wrapper with WebOS backend dependencies",
    )
    parser.add_argument(
        "--overlay",
        type=Path,
        help="Optional viewer with updated apps.json and built Files package",
    )
    parser.add_argument(
        "--output",
        type=Path,
        required=True,
        help="Private directory for reports and masked screenshots",
    )
    parser.add_argument("--renderer", choices=["gpu", "software"], required=True)
    parser.add_argument("--widths", type=int, nargs="+", default=[390, 1366])
    args = parser.parse_args()
    os.umask(0o077)
    if not __debug__:
        raise RuntimeError("Run with Python assertions enabled.")
    flags = (
        ["--enable-gpu", "--ignore-gpu-blocklist", "--use-gl=angle", "--use-angle=gl"]
        if args.renderer == "gpu"
        else [
            "--use-gl=angle",
            "--use-angle=swiftshader",
            "--enable-unsafe-swiftshader",
        ]
    )
    with development(args) as origin, sync_playwright() as pw:
        browser = pw.chromium.launch(
            channel="chromium",
            headless=True,
            args=flags
            + ["--disable-background-networking", "--disable-component-update"],
        )
        try:
            for width in args.widths:
                run(
                    browser,
                    origin,
                    args.overlay or args.viewer,
                    args.output,
                    args.renderer,
                    width,
                )
        finally:
            browser.close()
