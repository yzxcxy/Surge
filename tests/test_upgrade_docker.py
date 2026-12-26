"""Upgrade failures must never restart the old server or restore its restart policy."""
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from contextlib import redirect_stdout, redirect_stderr
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('upgrade', Path(__file__).parents[1] / 'scripts/upgrade-docker.py')
upgrade = importlib.util.module_from_spec(spec)
spec.loader.exec_module(upgrade)


class UpgradeTests(unittest.TestCase):
    def run_upgrade(self, failure=None):
        old = {
            'Id': 'old-id', 'Name': '/surge', 'Image': 'previous-image',
            'State': {'Running': True},
            'Config': {'Env': ['SURGE_TOKEN=test-token'], 'Labels': {}, 'WorkingDir': '/surge-old'},
            'HostConfig': {'RestartPolicy': {'Name': 'unless-stopped'}, 'Binds': ['surge_data:/data']},
            'Mounts': [{'Destination': '/data', 'Source': '/volumes/surge_data', 'Name': 'surge_data', 'Type': 'volume', 'RW': True}],
        }
        commands = []

        def docker(*args, **kwargs):
            commands.append(args)
            if failure == 'start' and args == ('start', 'new-id'):
                raise RuntimeError('new start failed')
            if args[0] == 'version':
                output = b'linux/amd64'
            elif args[0] == 'ps':
                output = b'old-id'
            elif args[0] == 'inspect':
                output = json.dumps([old]).encode()
            elif args[0] == 'image':
                output = b'new-image'
            else:
                output = b''
            return subprocess.CompletedProcess(args, 0, output, b'')

        def backup(old_id, destination):
            if failure == 'backup':
                raise RuntimeError('backup failed')
            if failure == 'interrupt':
                raise KeyboardInterrupt()
            destination.parent.mkdir()
            destination.write_bytes(b'backup')

        def create(name, config):
            self.assertEqual(config['Image'], upgrade.IMAGE)
            self.assertEqual(config['WorkingDir'], '/app')
            self.assertEqual(config['HostConfig']['RestartPolicy']['Name'], 'unless-stopped')
            if failure == 'create':
                raise RuntimeError('create failed')
            return 'new-id'

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / upgrade.ARCHIVE).write_bytes(b'image archive')
            with patch.multiple(upgrade, ROOT=root, SHA256=hashlib.sha256(b'image archive').hexdigest(),
                                docker=docker, backup=backup, api_create=create), \
                    patch.object(upgrade, 'healthy', return_value=failure != 'health'), \
                    patch.dict(upgrade.os.environ, {'DOCKER_HOST': 'unix:///var/run/docker.sock'}), \
                    patch.object(upgrade.sys, 'argv', ['upgrade']), redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
                if failure:
                    with self.assertRaises((RuntimeError, KeyboardInterrupt)):
                        upgrade.main()
                else:
                    upgrade.main()

        self.assertNotIn(('start', 'old-id'), commands)
        self.assertEqual([c for c in commands if c[0] == 'update' and c[-1] == 'old-id'],
                         [('update', '--restart=no', 'old-id')])
        self.assertLess(commands.index(('update', '--restart=no', 'old-id')),
                        commands.index(('stop', '-t', '15', 'old-id')))
        if not failure:
            self.assertIn(('start', 'new-id'), commands)
            self.assertIn(('rm', 'old-id'), commands)
            self.assertLess(commands.index(('start', 'new-id')), commands.index(('rm', 'old-id')))
        else:
            self.assertNotIn(('rm', 'old-id'), commands)
        self.assertFalse(any('-v' in c for c in commands))
        if failure in ('start', 'health'):
            self.assertIn(('update', '--restart=no', 'new-id'), commands)
            self.assertIn(('rm', '-f', 'new-id'), commands)

    def test_success_only_starts_new_container(self):
        self.run_upgrade()

    def test_failures_and_interruption_never_restart_old_container(self):
        for failure in ('backup', 'create', 'start', 'health', 'interrupt'):
            with self.subTest(failure=failure):
                self.run_upgrade(failure)

    def test_cleanup_only_removes_stopped_matching_upgrade_leftovers(self):
        active = {'Id': 'current', 'Name': '/surge', 'Mounts': [{'Destination': '/data', 'Source': '/data/surge'}]}
        def retired(id, name, source='/data/surge', running=False):
            return {'Id': id, 'Name': name, 'State': {'Running': running},
                    'Mounts': [{'Destination': '/data', 'Source': source}]}
        containers = [retired('match', '/surge-surge-rollback-20261127-200329'),
                      retired('running', '/surge-surge-rollback-running', running=True),
                      retired('other-data', '/surge-surge-rollback-other', source='/other'),
                      retired('unrelated', '/unrelated')]
        with patch.object(upgrade, 'docker') as docker, redirect_stdout(io.StringIO()):
            upgrade.cleanup_retired(active, containers)
        self.assertEqual(docker.call_args_list, [unittest.mock.call('update', '--restart=no', 'match'),
                                                unittest.mock.call('rm', 'match')])


if __name__ == '__main__':
    unittest.main()
