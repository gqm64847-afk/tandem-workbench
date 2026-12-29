"""Temporary credentials for the macOS release job. No changes to a developer's keychain."""
import base64
from contextlib import contextmanager
import os
import re
import secrets
import shlex
import subprocess


def security(*args):
    # Never include arguments, output or the generated password in an exception.
    try:
        proc = subprocess.run(['/usr/bin/security', *args], capture_output=True, timeout=60)
    except (subprocess.TimeoutExpired, OSError):
        raise RuntimeError('Keychain operation did not finish') from None
    if proc.returncode:
        raise RuntimeError(f'Temporary keychain operation failed ({args[0]})')
    return proc.stdout.decode()


def write_secret(path, encoded):
    data = base64.b64decode(''.join(encoded.split()), validate=True)
    if not data:
        raise RuntimeError('Empty signing credential')
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, 'wb') as f:
        f.write(data)


@contextmanager
def hosted(temp):
    if (os.environ.get('GITHUB_ACTIONS') != 'true' or os.environ.get('RUNNER_ENVIRONMENT') != 'github-hosted'
            or os.environ.get('GITHUB_REF') != 'refs/heads/main'
            or os.environ.get('GITHUB_EVENT_NAME') != 'workflow_dispatch'):
        raise RuntimeError('CI mode requires a manual dispatch on main on a hosted runner')
    fields = ('MACOS_CERTIFICATE_P12_BASE64', 'MACOS_CERTIFICATE_PASSWORD',
              'ASC_KEY_P8_BASE64', 'ASC_KEY_ID', 'ASC_ISSUER_ID')
    values = {k: os.environ.pop(k, '') for k in fields}
    if (not all(values.values()) or not re.fullmatch('[A-Z0-9]{10}', values['ASC_KEY_ID'])
            or not re.fullmatch('[a-fA-F0-9-]{36}', values['ASC_ISSUER_ID'])):
        raise RuntimeError('The macOS signing environment is incomplete')
    p12 = temp / 'application.p12'
    key = temp / 'notary.p8'
    chain = str(temp / 'tandem.keychain-db')
    password = secrets.token_hex(32)
    previous = shlex.split(security('list-keychains', '-d', 'user'))
    created = False
    try:
        write_secret(p12, values['MACOS_CERTIFICATE_P12_BASE64'])
        write_secret(key, values['ASC_KEY_P8_BASE64'])
        security('create-keychain', '-p', password, chain)
        created = True
        security('set-keychain-settings', '-lut', '3600', chain)
        security('unlock-keychain', '-p', password, chain)
        security('import', str(p12), '-k', chain, '-P', values['MACOS_CERTIFICATE_PASSWORD'],
                 '-T', '/usr/bin/codesign', '-f', 'pkcs12')
        p12.unlink()
        security('set-key-partition-list', '-S', 'apple-tool:,apple:,codesign:', '-s', '-k', password, chain)
        security('list-keychains', '-d', 'user', '-s', chain, *previous)
        yield (['--key', key, '--key-id', values['ASC_KEY_ID'], '--issuer', values['ASC_ISSUER_ID']], chain)
    finally:
        p12.unlink(missing_ok=True)
        key.unlink(missing_ok=True)
        if created:
            try:
                security('list-keychains', '-d', 'user', '-s', *previous)
            finally:
                security('delete-keychain', chain)
