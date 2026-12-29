"""Inspect the actual archives without extracting them or running foreign binaries."""
import hashlib
import json
import plistlib
from pathlib import Path, PurePosixPath
import stat
import struct
import sys
import tarfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]
VERSION = json.loads((ROOT / 'package.json').read_bytes())['version']


def check_app(files, base):
    assert json.loads(files[base+'package.json'])['main'] == 'portable/main.cjs'
    for filename in ('portable/main.cjs', 'portable/engine.mjs', 'portable/platform.cjs',
                     'portable/preload.cjs', 'portable/icon.png', 'dist/index.html',
                     'THIRD_PARTY_NOTICES.md', 'LICENSE'):
        assert files[base+filename] == (ROOT / filename).read_bytes(), filename
    for module in (ROOT / 'server').glob('*.mjs'):
        assert files[base+'server/'+module.name] == module.read_bytes(), module
    assert files[base+'node_modules/node-pty/LICENSE']
    assert files[base+'licenses/Frontend.txt']
    for name in files:
        assert not PurePosixPath(name).is_absolute() and '..' not in PurePosixPath(name).parts
        assert not name.endswith(('.jsonl','.sqlite','.key','.pem','default_app.asar','.log','.env'))
        assert '\\' not in name


def check_macho(data, arch):
    assert data[:4] == b'\xcf\xfa\xed\xfe'
    assert struct.unpack_from('<I',data,4)[0] == {'x64':0x01000007,'arm64':0x0100000c}[arch]
    offset = 32
    for _ in range(struct.unpack_from('<I',data,16)[0]):
        cmd, size = struct.unpack_from('<II',data,offset)
        if cmd == 0x1d:  # LC_CODE_SIGNATURE
            start, length = struct.unpack_from('<II',data,offset+8)
            assert start+length <= len(data) and data[start:start+4] == b'\xfa\xde\x0c\xc0'
            return
        offset += size
    raise AssertionError('Missing Mach-O signature')


def mac(path, arch):
    with zipfile.ZipFile(path) as z:
        files = {n.filename:z.read(n) for n in z.infolist() if not n.is_dir()}
        assert len(files) == len(z.infolist())
        modes = {n.filename:n.external_attr >> 16 for n in z.infolist()}
    base = 'Tandem.app/Contents/'
    check_app(files,base+'Resources/app/')
    assert sum(stat.S_ISLNK(m) for m in modes.values()) == 14
    assert files[base+'Frameworks/Electron Framework.framework/Versions/Current'] == b'A'
    manifests = [n for n in files if n.endswith('/_CodeSignature/CodeResources')]
    assert len(manifests) == 9
    for name in manifests:
        parent = name.removesuffix('_CodeSignature/CodeResources')
        for relative,entry in plistlib.loads(files[name])['files2'].items():
            if 'hash2' in entry:
                assert hashlib.sha256(files[parent+relative]).digest() == entry['hash2'], relative
    for name in files:
        if name.endswith('/Contents/Info.plist'):
            app = plistlib.loads(files[name])
            assert app['CFBundleVersion'] == VERSION
            exe = name.removesuffix('Info.plist')+'MacOS/'+app['CFBundleExecutable']
            assert modes[exe]&0o111
            check_macho(files[exe],arch)
    lib = base+'Resources/app/node_modules/node-pty/prebuilds/darwin-'+arch+'/'
    assert modes[lib+'spawn-helper'] & 0o111
    for name in (lib+'pty.node',lib+'spawn-helper',base+'Frameworks/Electron Framework.framework/Versions/A/Electron Framework'):
        check_macho(files[name],arch)


def linux(path,arch):
    with tarfile.open(path,'r:gz') as archive:
        files, modes = {}, {}
        for info in archive:
            assert info.isfile() and not info.mode & 0o6000 and info.name not in files
            files[info.name] = archive.extractfile(info).read()
            modes[info.name] = info.mode
    check_app(files,'Tandem/resources/app/')
    for exe in ('Tandem','chrome-sandbox','chrome_crashpad_handler'):
        assert modes['Tandem/'+exe] & 0o111
    addon = f'Tandem/resources/app/node_modules/node-pty/prebuilds/linux-{arch}/pty.node'
    assert b'napi_register_module_v1' in files[addon]
    for name in ('Tandem/Tandem',addon):
        assert files[name][:6] == b'\x7fELF\x02\x01'
        assert struct.unpack_from('<H',files[name],18)[0] == {'arm64':183,'x64':62}[arch]


if __name__ == '__main__':
    for target in sys.argv[1:] or ('linux-x64','linux-arm64','darwin-x64','darwin-arm64'):
        system, cpu = target.split('-')
        suffix = f'macOS-{cpu}.zip' if system == 'darwin' else f'Linux-{cpu}.tar.gz'
        package = ROOT / 'release' / f'Tandem-{VERSION}-{suffix}'
        (mac if system == 'darwin' else linux)(package, cpu)
        print('PASS',package.name,flush=True)
