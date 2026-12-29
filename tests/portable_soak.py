"""Exercise the exact bundled frontend, Node and server modules for an extended session.
Only the test entry point is added to a disposable extraction. No launcher, real user
profile, external service or installed CLI is required or used.
"""
import argparse
from hashlib import sha256
from pathlib import Path
from shutil import copyfile
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from playwright.sync_api import expect, sync_playwright

import draft_endurance
import endurance
import reading_ui
from native_ui import ROOT, fixture


def unpack(temp, web):
    name = "Tandem-Web-0.8.2" if web else "Tandem-0.8.2"
    archive = ROOT / 'release' / (name + '-Windows-x64.zip')
    checksum = Path(str(archive) + '.sha256').read_text('ascii').strip().split()[0]
    assert sha256(archive.read_bytes()).hexdigest() == checksum
    dest = Path(temp) / "测试 环境"
    folder = dest / name
    with ZipFile(archive) as z:
        for info in z.infolist():
            relative = info.filename.replace('\\', '/')
            assert relative.startswith(name+'/') and '..' not in relative.split('/') and ':' not in relative
        z.extractall(dest)
    assert (folder / 'dist' / 'index.html').read_bytes() == (ROOT / 'dist' / 'index.html').read_bytes()
    (folder / 'tests').mkdir()
    copyfile(ROOT / 'tests' / 'native_fixture.mjs', folder / 'tests' / 'native_fixture.mjs')
    print(name, 'sha256', checksum, flush=True)
    return folder


if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('scenario', choices=['split', 'reading', 'draft'])
    ap.add_argument('--minutes', type=float, default=2)
    ap.add_argument('--interval', type=float, default=15)
    ap.add_argument('--web', action='store_true')
    ap.add_argument('--channel', choices=['chrome', 'msedge'], default='msedge')
    ap.add_argument('--diagnose', action='store_true')
    opts = ap.parse_args()
    if opts.scenario == 'draft':
        opts.web = True
    flags = ['--web'] if opts.web else []
    if opts.scenario == 'reading':
        flags.append('--reading')
    expect.set_options(timeout=12000)
    with TemporaryDirectory(prefix='tandem-soak-', ignore_cleanup_errors=False) as temp:
        release = unpack(temp, opts.web)
        with fixture(*flags, package=release) as (base, project, control), sync_playwright() as pw:
            client = pw.chromium.launch(channel=opts.channel, headless=True)
            try:
                if opts.scenario == 'split':
                    endurance.run(client, opts, base, project, control)
                elif opts.scenario == 'reading':
                    page = client.new_page(locale='zh-CN', reduced_motion='reduce',
                                           viewport=dict(width=1480, height=888))
                    reading_ui.run(page, base, control, opts)
                else:
                    context = client.new_context(locale='zh-CN', viewport=dict(width=1440,height=880))
                    draft_endurance.check(context, base, control('invite')['ticket'], opts.minutes, opts.interval)
            finally:
                client.close()
