"""Check the published Tandem ZIP or sign and notarize it on macOS. Python 3.9+."""
import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import platform
import plistlib
import re
import shutil
import subprocess
import sys
import tempfile
import urllib.request

VERSION = '0.8.3'
RELEASE = f'https://github.com/gqm64847-afk/tandem-workbench/releases/download/v{VERSION}'
# Only these reviewed bytes may execute or be submitted under a Developer ID.
ORIGINAL = {
    'arm64': 'a9d246ce0cc29db5576f02726d3ba6b40f40dd810365d46e183504c2c22b6126',
    'x64': '8428ebb86ba83c57c9e31459fefbf224c6254510a15d83e3f0faed9503b162c2',
}
MACH_ARCH = {'arm64': 'arm64', 'x64': 'x86_64'}
HERE = Path(__file__).resolve().parent
ROOT = HERE.parent if HERE.name == 'portable' else HERE
OUTPUT = ROOT / 'release' / 'mac-verification'
EXEC = 'Contents/MacOS/Tandem'


def require(condition, detail):
    if not condition:
        raise RuntimeError(detail)


def run(*args, timeout=180, env=None, cwd=None, error_output=False):
    result = subprocess.run(args, capture_output=True, timeout=timeout, env=env, cwd=cwd)
    output = result.stdout.decode(errors='replace')
    errors = result.stderr.decode(errors='replace')
    if result.returncode:
        raise RuntimeError(f'{Path(args[0]).name} failed ({result.returncode}): {errors[-1000:]}')
    return (output + errors if error_output else output).strip()


def digest(path):
    with path.open('rb') as f:
        h = hashlib.sha256()
        for block in iter(lambda: f.read(1024*1024), b''):
            h.update(block)
    return h.hexdigest()


def filename(arch, signed=False):
    return f'Tandem-{VERSION}-macOS-{arch}' + ('-notarized.zip' if signed else '.zip')


def original(arch, folder):
    path = folder / filename(arch)
    if not path.exists():
        folder.mkdir(exist_ok=True, parents=True)
        with tempfile.TemporaryDirectory(dir=folder) as temp:
            download = Path(temp) / 'download'
            with urllib.request.urlopen(RELEASE + '/' + path.name, timeout=180) as r, download.open('wb') as f:
                shutil.copyfileobj(r, f)
            require(digest(download) == ORIGINAL[arch], 'Download does not match published SHA-256')
            download.replace(path)
    require(digest(path) == ORIGINAL[arch], 'Unexpected ZIP. Refusing to sign or launch it.')
    return path


def check_host(arch, physical):
    require(sys.platform == 'darwin', 'A Mac with a logged-in graphical session is required')
    machine = platform.machine()
    model = run('/usr/sbin/sysctl', '-n', 'hw.model')
    translated = run('/usr/sbin/sysctl', '-in', 'sysctl.proc_translated')
    require(machine == MACH_ARCH[arch] and translated != '1', 'Use a native Python process on the matching CPU')
    require(os.getuid() != 0 and Path('/dev/console').stat().st_uid == os.getuid(),
            'Run in the graphical session of the logged-in user, without sudo')
    kind = 'macOS session'
    if os.environ.get('GITHUB_ACTIONS') == 'true':
        kind = 'GitHub Actions'
    if physical:
        vmm = run('/usr/sbin/sysctl', '-in', 'kern.hv_vmm_present')
        require(kind != 'GitHub Actions' and vmm == '0' and
                re.fullmatch(r'(?:iMac|Mac)[A-Za-z]*\d+,\d+', model),
                'Cannot confirm a local non-virtualized Mac. No physical check recorded.')
        kind = 'local Mac (operator confirmed, hardware checks passed)'
    return {'host': kind, 'model': model, 'macOS': platform.mac_ver()[0], 'cpu': machine}


def extract(archive, dest, arch):
    run('/usr/bin/ditto', '-x', '-k', archive, dest)
    app = dest / 'Tandem.app'
    meta = plistlib.loads((app / 'Contents/Info.plist').read_bytes())
    require(meta['CFBundleIdentifier'] == 'io.github.gqm64847-afk.tandem' and
            meta['CFBundleShortVersionString'] == VERSION, 'Unexpected application identity')
    for link in app.rglob('*'):
        if link.is_symlink():
            require(link.resolve(strict=True).is_relative_to(app.resolve()), 'Invalid framework link')
    for binary in (app / EXEC, app / 'Contents/Resources/app/node_modules/node-pty/prebuilds' /
                   ('darwin-' + arch) / 'pty.node'):
        require(run('/usr/bin/lipo', '-archs', binary) == MACH_ARCH[arch], 'Wrong CPU architecture')
    return app


def verify_signature(app, team=None):
    run('/usr/bin/codesign', '--verify', '--deep', '--strict', '--verbose=2', app)
    if team:
        for item in sign_order(app):
            desc = run('/usr/bin/codesign', '--display', '--verbose=4', item, error_output=True)
            require('Authority=Developer ID Application:' in desc and
                    f'TeamIdentifier={team}' in desc and 'Timestamp=' in desc and
                    re.search(r'flags=.*\bruntime\b', desc), 'Missing trusted signature on ' + item.name)


def sign_order(app):
    """Inner code before enclosing bundles. Avoid signing a symlink or executable twice."""
    frameworks = app / 'Contents/Frameworks'
    nested = sorted(frameworks.glob('*.framework'))
    helpers = sorted(frameworks.glob('*.app'))
    leaves = []
    for entry in sorted(app.rglob('*')):
        if entry.is_symlink() or not entry.is_file():
            continue
        with entry.open('rb') as f:
            if f.read(4) != b'\xcf\xfa\xed\xfe':
                continue
        if (entry == app / EXEC or
                any(entry == h/'Contents/MacOS'/h.stem for h in helpers) or
                any(entry == fw/'Versions/A'/fw.stem for fw in nested)):
            continue
        leaves.append(entry)
    require((len(nested), len(helpers), len(leaves)) == (4, 4, 7), 'Unexpected native code layout')
    return leaves + nested + helpers + [app]


def sign(app, team, temp, keychain):
    args = [keychain] if keychain else []
    listing = run('/usr/bin/security', 'find-identity', '-v', '-p', 'codesigning', *args)
    ids = re.findall(r'([0-9A-Fa-f]{40}) "Developer ID Application: [^"\n]+ \(' + team + r'\)"', listing)
    require(len(ids) == 1, 'Need exactly one valid Developer ID Application identity for this team')
    for item in sign_order(app):
        cmd = ['/usr/bin/codesign', '--force', '--timestamp', '--options', 'runtime', '--sign', ids[0]]
        if keychain:
            cmd += ['--keychain', keychain]
        if item.suffix == '.app':
            entitlements = {'com.apple.security.cs.allow-jit': True}
            if item == app:
                # Needed for the user-initiated Terminal login on macOS.
                entitlements['com.apple.security.automation.apple-events'] = True
            plist = temp / 'entitlements.plist'
            plist.write_bytes(plistlib.dumps(entitlements))
            cmd += ['--entitlements', plist]
        run(*cmd, item)
    verify_signature(app, team)


def zip_app(app, dest):
    run('/usr/bin/ditto', '-c', '-k', '--sequesterRsrc', '--keepParent', app, dest)


def notarize(app, arch, team, auth, keychain, temp, out):
    sign(app, team, temp, keychain)
    upload = out / (arch + '-submitted.zip')
    zip_app(app, upload)
    receipt = json.loads(run('/usr/bin/xcrun', 'notarytool', 'submit', upload, *auth,
                             '--output-format', 'json', timeout=1200))
    job = receipt['id']
    require(re.fullmatch('[a-fA-F0-9-]{36}', job), 'Missing Apple submission identifier')
    record = {'id': job, 'input': ORIGINAL[arch], 'submitted': digest(upload), 'status': 'Submitted'}
    save(out / f'{arch}-submission.json', record)
    print('Apple submission', job, flush=True)
    finish_notary(app, arch, team, auth, record, temp, out)


def finish_notary(app, arch, team, auth, record, temp, out):
    job = record['id']
    try:
        run('/usr/bin/xcrun', 'notarytool', 'wait', job, *auth, '--timeout', '35m', timeout=2200)
    except (RuntimeError, subprocess.TimeoutExpired):
        # Apple may still have finished the submission. The server's status is authoritative.
        pass
    result = json.loads(run('/usr/bin/xcrun', 'notarytool', 'info', job, *auth, '--output-format', 'json'))
    record['status'] = result.get('status', 'Unknown')
    save(out / f'{arch}-submission.json', record)
    require(result.get('id') == job and record['status'] == 'Accepted',
            'Apple has not accepted this build. Check notarytool log for ' + job)
    run('/usr/bin/xcrun', 'stapler', 'staple', app)
    assess(app, team)
    package = temp / filename(arch, True)
    zip_app(app, package)
    # Assess the extracted final archive too, including the stapled ticket.
    assess(extract(package, temp / 'final', arch), team)
    record['output'] = digest(package)
    target = out / package.name
    package.replace(target)
    save(out / f'{arch}-submission.json', record)
    (out / (target.name + '.sha256')).write_text(record['output'] + '  ' + target.name + '\n')
    (out / (arch + '-submitted.zip')).unlink(missing_ok=True)
    print('Notarized package', target.name, record['output'])


def resume(arch, team, profile, temp, out):
    record = json.loads((out / f'{arch}-submission.json').read_bytes())
    upload = out / (arch + '-submitted.zip')
    require(re.fullmatch('[a-fA-F0-9-]{36}', record['id']) and record['input'] == ORIGINAL[arch]
            and digest(upload) == record['submitted'] and not (out / filename(arch, True)).exists(),
            'The saved submission does not match this release or is already complete')
    app = extract(upload, temp / 'pending', arch)
    verify_signature(app, team)
    finish_notary(app, arch, team, ['--keychain-profile', profile], record, temp, out)


def assess(app, team):
    verify_signature(app, team)
    run('/usr/bin/xcrun', 'stapler', 'validate', app)
    result = run('/usr/sbin/spctl', '--assess', '--type', 'execute', '--verbose=4', app, error_output=True)
    require('source=Notarized Developer ID' in result, 'Gatekeeper did not confirm notarized Developer ID')


def save(path, data):
    path.write_text(json.dumps(data, indent=2, sort_keys=True) + '\n', encoding='utf-8')


def smoke(app, temp):
    profile = temp
    env = {'HOME': str(profile), 'TMPDIR': str(profile) + '/', 'PATH': '/usr/bin:/bin:/usr/sbin:/sbin',
           'LANG': 'en_US.UTF-8', 'CFFIXED_USER_HOME': str(profile)}
    output = run(app / EXEC, '--tandem-self-test', timeout=120, cwd=profile, env=env)
    require('Tandem desktop smoke OK' in output and
            any(p.read_text() == 'OK' for p in profile.glob('tandem-check-*/passed')),
            'Missing terminal, renderer, draft or close acknowledgement')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['test', 'notarize', 'resume', 'verify'])
    parser.add_argument('--arch', choices=ORIGINAL, default='arm64' if platform.machine() == 'arm64' else 'x64')
    parser.add_argument('--source', type=Path, default=OUTPUT.parent)
    parser.add_argument('--out', type=Path, default=OUTPUT)
    parser.add_argument('--physical', action='store_true', help='Operator confirms this is a physical Mac')
    parser.add_argument('--team', default=os.environ.get('APPLE_TEAM_ID'))
    parser.add_argument('--profile', help='Local notarytool Keychain profile name')
    parser.add_argument('--ci-credentials', action='store_true', help='Use a temporary keychain on hosted CI')
    args = parser.parse_args()
    arch, out = args.arch, args.out.resolve()
    require(sys.platform == 'darwin', 'Run on macOS with the Command Line Tools installed')
    require(not args.physical or args.action in ('test', 'verify'), 'Use --physical for test or verify')
    if args.action != 'test':
        require(re.fullmatch('[A-Z0-9]{10}', args.team or ''), 'Set the 10-character Apple Team ID')
    if args.action in ('test', 'verify'):
        host = check_host(arch, args.physical)
    elif args.action == 'resume':
        require(args.profile and not args.ci_credentials, 'Specify the local Keychain profile for your submission')
    else:
        require(bool(args.profile) != args.ci_credentials, 'Select a Keychain profile or CI credentials')
    out.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='Tandem macOS ', dir=out) as name:
        temp = Path(name)
        if args.action == 'resume':
            return resume(arch, args.team, args.profile, temp, out)
        if args.action == 'verify':
            archive = out / filename(arch, True)
            record = json.loads((out / f'{arch}-submission.json').read_bytes())
            require(record['status'] == 'Accepted' and digest(archive) == record['output'] and
                    record['input'] == ORIGINAL[arch], 'Archive does not match the accepted submission')
        else:
            archive = original(arch, args.source.resolve())
        app = extract(archive, temp / 'input', arch)
        if args.action == 'notarize':
            require(not (out / f'{arch}-submission.json').exists() and not (out / filename(arch, True)).exists()
                    and not (out / (arch + '-submitted.zip')).exists(),
                    'A submission or package already exists. Review it before starting with a new --out folder.')
            if args.ci_credentials:
                from mac_credentials import hosted
                with hosted(temp) as (auth, keychain):
                    notarize(app, arch, args.team, auth, keychain, temp, out)
            else:
                notarize(app, arch, args.team, ['--keychain-profile', args.profile], None, temp, out)
            return
        if args.action == 'verify':
            assess(app, args.team)
        else:
            verify_signature(app)
        with tempfile.TemporaryDirectory(prefix='tandem-', dir='/tmp') as sandbox:
            smoke(app, Path(sandbox))
        report = {**host, 'version': VERSION, 'filename': archive.name, 'sha256': digest(archive),
                  'signature': 'verified', 'notarizationChecked': args.action == 'verify',
                  'desktopSmoke': 'passed', 'completedAt': datetime.now(timezone.utc).isoformat()}
        scope = 'physical' if args.physical else 'desktop'
        save(out / f'{arch}-{scope}-{args.action}.json', report)
        print(json.dumps(report, sort_keys=True))


if __name__ == '__main__':
    try:
        main()
    except subprocess.TimeoutExpired:
        sys.exit('macOS command timed out. Check the submission record before retrying.')
    except (OSError, ValueError, RuntimeError, KeyError) as exc:
        sys.exit(str(exc))
