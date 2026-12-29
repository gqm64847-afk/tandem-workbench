"""Offline tests for release decisions. No Apple account, credentials or app execution."""
from pathlib import Path
from tempfile import TemporaryDirectory
import json
import os
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'portable'))
import mac_release as mac
import mac_credentials as credentials


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.app = self.root / 'Tandem.app'

    def test_wrong_input_is_refused(self):
        (self.root / mac.filename('arm64')).write_bytes(b'not the release')
        with self.assertRaisesRegex(RuntimeError, 'Unexpected ZIP'):
            mac.original('arm64', self.root)

    def test_missing_or_wrong_architecture_fails(self):
        with patch.object(mac.sys, 'platform', 'darwin'), patch.object(mac.platform, 'machine', return_value='x86_64'), \
             patch.object(mac, 'run', return_value='0'):
            with self.assertRaisesRegex(RuntimeError, 'CPU'):
                mac.check_host('arm64', True)

    def test_virtual_runner_never_counts_as_physical(self):
        for model, vmm, github in [('Mac14,12', '1', ''), ('VirtualMac2,1', '0', ''),
                                    ('Mac14,12', '0', 'true'), ('Mac14,12', '', '')]:
            with self.subTest(model=model, vmm=vmm, github=github), \
                 patch.object(mac.sys, 'platform', 'darwin'), \
                 patch.object(mac.platform, 'machine', return_value='arm64'), \
                 patch.object(mac.os, 'getuid', create=True, return_value=501), \
                 patch.object(mac.Path, 'stat') as stat, \
                 patch.dict(os.environ, {'GITHUB_ACTIONS': github}), \
                 patch.object(mac, 'run', side_effect=[model, '0', vmm]):
                stat.return_value.st_uid = 501
                with self.assertRaisesRegex(RuntimeError, 'non-virtualized'):
                    mac.check_host('arm64', True)

    def test_gatekeeper_must_confirm_notarization(self):
        with patch.object(mac, 'verify_signature'), patch.object(mac, 'run', side_effect=['', 'source=Developer ID']):
            with self.assertRaisesRegex(RuntimeError, 'Gatekeeper'):
                mac.assess(self.app, 'TESTTEAM12')

    def test_smoke_needs_process_output_and_saved_marker(self):
        with patch.object(mac, 'run', return_value='Tandem desktop smoke OK'):
            with self.assertRaisesRegex(RuntimeError, 'acknowledgement'):
                mac.smoke(self.app, self.root)

    def test_no_submission_for_untrusted_identity(self):
        with patch.object(mac, 'run', return_value='Apple Distribution: Example (TESTTEAM12)') as run:
            with self.assertRaisesRegex(RuntimeError, 'Developer ID Application'):
                mac.sign(self.app, 'TESTTEAM12', self.root, None)
            self.assertEqual(run.call_count, 1)

    @patch('builtins.print')
    def test_only_accepted_submission_can_create_a_release(self, _print):
        job = '00000000-0000-0000-0000-000000000001'
        for status in ['Invalid', 'In Progress', 'Accepted']:
            with self.subTest(status=status), TemporaryDirectory(dir=self.root) as temp:
                out = Path(temp)
                tmp = out / 'session'
                tmp.mkdir()
                calls = []

                def command(*args, **kwargs):
                    calls.append(args[2])
                    return json.dumps({'id': job, 'status': status})

                def archive(app, dest):
                    dest.write_bytes(b'unit test only')

                with patch.object(mac, 'sign'), patch.object(mac, 'run', side_effect=command), \
                     patch.object(mac, 'zip_app', side_effect=archive), patch.object(mac, 'extract'), \
                     patch.object(mac, 'assess') as assess:
                    args = self.app, 'arm64', 'TESTTEAM12', [], None, tmp, out
                    if status == 'Accepted':
                        mac.notarize(*args)
                        self.assertEqual(assess.call_count, 2)
                        self.assertEqual(calls[-1], 'staple')
                    else:
                        with self.assertRaisesRegex(RuntimeError, 'not accepted'):
                            mac.notarize(*args)
                        self.assertNotIn('staple', calls)
                        assess.assert_not_called()
                    self.assertEqual((out / mac.filename('arm64', True)).exists(), status == 'Accepted')

    def test_resume_checks_exact_signed_bytes_before_contacting_apple(self):
        pending = self.root / 'arm64-submitted.zip'
        pending.write_bytes(b'test')
        mac.save(self.root / 'arm64-submission.json',
                 {'id':'00000000-0000-0000-0000-000000000001',
                  'input':mac.ORIGINAL['arm64'], 'submitted':mac.digest(pending)})
        pending.write_bytes(b'replaced')
        with patch.object(mac, 'run') as cmd:
            with self.assertRaisesRegex(RuntimeError, 'saved submission'):
                mac.resume('arm64', 'TESTTEAM12', 'profile', self.root, self.root)
            cmd.assert_not_called()

    def test_temporary_keychain_cleanup_after_error(self):
        values = dict(GITHUB_ACTIONS='true', RUNNER_ENVIRONMENT='github-hosted',
                      GITHUB_REF='refs/heads/main', GITHUB_EVENT_NAME='workflow_dispatch',
                      MACOS_CERTIFICATE_P12_BASE64='dGVzdA==', MACOS_CERTIFICATE_PASSWORD='example',
                      ASC_KEY_P8_BASE64='dGVzdA==', ASC_KEY_ID='0123456789',
                      ASC_ISSUER_ID='00000000-0000-0000-0000-000000000001')
        with patch.dict(os.environ, values), patch.object(credentials, 'security', return_value='"login"') as sec:
            with self.assertRaisesRegex(RuntimeError, 'simulated failure'):
                with credentials.hosted(self.root):
                    self.assertNotIn('ASC_KEY_P8_BASE64', os.environ)
                    raise RuntimeError('simulated failure')
            self.assertFalse(list(self.root.iterdir()))
            self.assertEqual(sec.call_args_list[-2].args, ('list-keychains', '-d', 'user', '-s', 'login'))
            self.assertEqual(sec.call_args_list[-1].args[0], 'delete-keychain')


if __name__ == '__main__':
    unittest.main()
