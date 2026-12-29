"""Package Tandem for macOS or Linux from a built frontend. Python 3.10+."""
import argparse
from dataclasses import dataclass
import hashlib
import io
import json
import os
from pathlib import Path
import plistlib
import shutil
import stat
import struct
import subprocess
import sys
import tarfile
import tempfile
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parents[1]
CACHE = ROOT / '.tmp/portable-runtime'
OUT = ROOT / 'release'
APP = json.loads((ROOT / 'portable/package.json').read_bytes())
VERSION = APP['version']
ELECTRON = '45.8.2'
BUNDLE_ID = 'io.github.gqm64847-afk.tandem'
HASHES = {
    'darwin-arm64': '4b70082b29acbb746d1a0d4f20290ca7f988f2c07a29a2082b2b3b88bac79b1e',
    'darwin-x64': '5f24b6b10fdc4c40ca1ff4927cc4f7f29a3743f63230a4970d10c282f5b8ab2f',
    'linux-arm64': '95495383472fad0dd0ad369db46ec53b59ec74b47ce44efc3f67011b8b31eecc',
    'linux-x64': 'fac4e412c83c71d4fe78c098aba46486db84e76e7511bce28dfe914ee2c737a3',
}
PTY_VERSION = '1.2.0-beta.19'
PTY = {
    'arm64': 'aebe2b6e7c7d9f6e4203fbd3ebf8c9979d306bf5f30ff8a2aaa005a60c4cfcf0',
    'x64': '496984a5de418b484401d919abe7ce5107508ead455698120ac305ba3b4e3d68',
}


def fetch(name, url, digest):
    path = CACHE / name
    if not path.is_file():
        print('Downloading', name, flush=True)
        with urllib.request.urlopen(url, timeout=180) as response, tempfile.NamedTemporaryFile(
                dir=CACHE, delete=False) as f:
            shutil.copyfileobj(response, f)
        os.replace(f.name, path)
    if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
        raise ValueError('Unexpected SHA256 for ' + name)
    return path


@dataclass
class Entry:
    data: bytes
    mode: int = 0o644
    link: bool = False


def app_files(target):
    arch = target.split('-')[1]
    yield 'package.json', Entry(json.dumps(dict(APP, main='portable/main.cjs')).encode())
    for name in ('main.cjs', 'preload.cjs', 'engine.mjs', 'platform.cjs', 'icon.png'):
        yield 'portable/' + name, Entry((ROOT / 'portable' / name).read_bytes())
    for name in ('LICENSE', 'THIRD_PARTY_NOTICES.md', 'dist/index.html'):
        yield name, Entry((ROOT / name).read_bytes())
    yield 'licenses/Frontend.txt', Entry((CACHE / 'Frontend.txt').read_bytes())
    for path in sorted((ROOT / 'server').glob('*.mjs')):
        yield 'server/' + path.name, Entry(path.read_bytes())
    base = 'node_modules/node-pty/'
    if target.startswith('linux'):
        package = 'node-pty-linux-' + arch
        name = f'{package}-{PTY_VERSION}.tgz'
        source = fetch('lydell-' + name, f'https://registry.npmjs.org/@lydell/{package}/-/{name}', PTY[arch])
        with tarfile.open(source, 'r:gz') as t:
            for info in t:
                path = info.name.removeprefix('package/')
                if path in ('LICENSE', 'package.json', f'prebuilds/{target}/pty.node') or (
                        path.startswith('lib/') and path.endswith('.js')):
                    yield base + path, Entry(t.extractfile(info).read())
    else:
        library = ROOT / base
        for path in sorted((library / 'lib').glob('*.js')):
            if not path.name.endswith('.test.js'):
                yield base + 'lib/' + path.name, Entry(path.read_bytes())
        for name in ('LICENSE', 'package.json', f'prebuilds/{target}/pty.node', f'prebuilds/{target}/spawn-helper'):
            yield base + name, Entry((library / name).read_bytes(), 0o755 if name.endswith('helper') else 0o644)


def mac_plist(data):
    info = plistlib.loads(data)
    name = info['CFBundleName'].replace('Electron', 'Tandem', 1)
    helper = name != 'Tandem'
    suffix = ('.helper' + ('.' + name.split('(')[1][:-1].lower() if '(' in name else '')) if helper else ''
    info.update(CFBundleName=name, CFBundleDisplayName=name, CFBundleExecutable=name,
                CFBundleIdentifier=BUNDLE_ID + suffix, CFBundleShortVersionString=VERSION, CFBundleVersion=VERSION)
    info.pop('ElectronAsarIntegrity', None)
    if not helper:
        info['NSAppleEventsUsageDescription'] = 'Open Terminal for the selected Agent login when requested.'
    return plistlib.dumps(info)


def entries(target):
    mac = target.startswith('darwin')
    name = f'electron-v{ELECTRON}-{target}.zip'
    url = f'https://github.com/electron/electron/releases/download/v{ELECTRON}/{name}'
    with zipfile.ZipFile(fetch(name, url, HASHES[target])) as source:
        for info in source.infolist():
            path = info.filename
            if info.is_dir() or path.endswith('default_app.asar') or path == 'version':
                continue
            data = source.read(info)
            if mac:
                if not path.startswith('Electron.app/'):
                    path = 'Contents/Resources/licenses/' + path
                else:
                    path = path.removeprefix('Electron.app/').replace('Electron Helper', 'Tandem Helper')
                if path == 'Contents/MacOS/Electron':
                    path = 'Contents/MacOS/Tandem'
                elif path == 'Contents/Info.plist' or path.endswith('.app/Contents/Info.plist'):
                    data = mac_plist(data)
                elif path == 'Contents/Resources/electron.icns':
                    png = (ROOT / 'portable/icon.png').read_bytes()
                    data = struct.pack('>4sI4sI', b'icns', len(png)+16, b'ic08', len(png)+8) + png
            elif path == 'electron':
                path = 'Tandem'
            mode = info.external_attr >> 16
            yield path, Entry(data, mode & 0o777, stat.S_ISLNK(mode))
    for name, item in app_files(target):
        yield ('Contents/Resources/app/' if mac else 'resources/app/') + name, item


def linux_archive(target, dest):
    with tarfile.open(dest, 'w:gz', compresslevel=6) as out:
        for name, item in entries(target):
            info = tarfile.TarInfo('Tandem/' + name)
            info.mode = item.mode
            if item.link:
                info.type = tarfile.SYMTYPE
                info.linkname = item.data.decode()
            else:
                info.size = len(item.data)
            out.addfile(info, io.BytesIO(item.data))


def sign_mac(bundle, signer):
    contents = bundle / 'Contents'
    native = contents / 'Resources/app/node_modules/node-pty/prebuilds'
    for binary in native.glob('*/*'):
        if sys.platform == 'darwin':
            subprocess.run(['codesign', '--force', '--sign', '-', '--timestamp=none', binary], check=True)
        else:
            subprocess.run([signer, 'sign', binary], check=True)
    if sys.platform == 'darwin':
        subprocess.run(['codesign', '--force', '--deep', '--sign', '-', '--timestamp=none', bundle], check=True)
        subprocess.run(['codesign', '--verify', '--deep', '--strict', bundle], check=True)
    elif os.name != 'nt':
        subprocess.run([signer, 'sign', bundle], check=True)
    else:
        # Windows cannot normally create the symlinks inside a Mac framework.
        # Sign each version first, then let the outer signer see its executable
        # and plist via temporary hardlinks. Only the original symlinks ship.
        frameworks = contents / 'Frameworks'
        for fw in frameworks.glob('*.framework'):
            current = fw / 'Versions/A'
            subprocess.run([signer, 'sign', current], check=True)
            (fw / 'Resources').mkdir()
            for part in ['Resources/Info.plist', fw.stem]:
                (fw / part).hardlink_to(current / part)
        for helper in frameworks.glob('*.app'):
            subprocess.run([signer, 'sign', helper], check=True)
        subprocess.run([signer, 'sign', '--shallow', bundle], check=True)
        for fw in frameworks.glob('*.framework'):
            (fw / 'Resources/Info.plist').unlink()
            (fw / 'Resources').rmdir()
            (fw / fw.stem).unlink()


def mac_archive(target, dest, signer):
    with tempfile.TemporaryDirectory(dir=CACHE) as temp:
        bundle = Path(temp) / 'Tandem.app'
        modes, links = {}, {}
        for name, item in entries(target):
            filename = bundle / name
            filename.parent.mkdir(parents=True, exist_ok=True)
            if item.link:
                links[name] = item.data
                if os.name != 'nt':
                    filename.symlink_to(item.data.decode())
                continue
            filename.write_bytes(item.data)
            modes[name] = item.mode
            if os.name != 'nt':
                filename.chmod(item.mode)
        sign_mac(bundle, signer)
        with zipfile.ZipFile(dest, 'w', compression=zipfile.ZIP_DEFLATED) as out:
            files = {p.relative_to(bundle).as_posix(): p for p in bundle.rglob('*')
                     if not p.is_symlink() and p.is_file()}
            for name in sorted(files.keys() | links.keys()):
                info = zipfile.ZipInfo('Tandem.app/' + name)
                info.create_system = 3
                info.compress_type = zipfile.ZIP_DEFLATED
                if name in links:
                    info.external_attr = (stat.S_IFLNK | 0o777) << 16
                    out.writestr(info, links[name])
                else:
                    info.external_attr = (stat.S_IFREG | modes.get(name, 0o644)) << 16
                    out.writestr(info, files[name].read_bytes())


def build(target, signer):
    os_name, arch = target.split('-')
    suffix = f'macOS-{arch}.zip' if os_name == 'darwin' else f'Linux-{arch}.tar.gz'
    dest = OUT / f'Tandem-{VERSION}-{suffix}'
    part = dest.with_suffix('.part')
    if os_name == 'darwin':
        mac_archive(target, part, signer)
    else:
        linux_archive(target, part)
    os.replace(part, dest)
    print(hashlib.sha256(dest.read_bytes()).hexdigest(), dest.name, flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('targets', nargs='+', choices=HASHES)
    parser.add_argument('--signer', default='rcodesign', help='rcodesign executable for cross-builds')
    args = parser.parse_args()
    CACHE.mkdir(exist_ok=True, parents=True)
    OUT.mkdir(exist_ok=True)
    if VERSION != json.loads((ROOT / 'package.json').read_bytes())['version']:
        raise RuntimeError('Desktop and frontend versions differ')
    subprocess.run(['node', 'desktop/notices.mjs', CACHE / 'Frontend.txt'], cwd=ROOT, check=True)
    for requested in args.targets:
        build(requested, args.signer)
