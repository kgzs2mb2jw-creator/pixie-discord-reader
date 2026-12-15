"""Explicit Docker integration test using ONLY newly generated synthetic evidence.

No login, model inference, Discord call or existing Docker auth volume is used.
The random test project and its empty volumes are removed on completion.
"""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import uuid

import host
from test_isolation import fixture


def main():
    env = host.docker_environment()
    docker = host.docker_binary()
    context = host.local_context(docker, env)
    project = 'pixie-analysis-smoke-' + uuid.uuid4().hex[:12]
    with tempfile.TemporaryDirectory(prefix='pixie-docker-smoke-') as temporary:
        root = Path(temporary).resolve()
        archive = root / 'archive'
        fixture(archive)
        reports = root / 'reports'
        reports.mkdir(mode=0o700)
        env.update(PIXIE_ANALYSIS_INPUT=str(archive), PIXIE_ANALYSIS_REPORTS=str(reports),
                   PIXIE_ANALYSIS_GUILD=host.GUILDS['pixie'])
        command = [docker, '--context', context, 'compose', '--env-file', os.devnull,
                   '--project-directory', str(host.HERE), '--file', str(host.HERE / 'compose.yaml'),
                   '--project-name', project]

        def run(*args, **kwargs):
            return subprocess.run(command + list(args), env=env, text=True, capture_output=True, **kwargs)

        try:
            config = run('config', '--format', 'json', check=True)
            services = json.loads(config.stdout)['services']
            analysis, broker, auth, compare = (services[n] for n in ('analysis', 'broker', 'auth', 'compare'))
            for service in (analysis, auth):
                assert service['network_mode'] == 'none' and service['read_only']
                assert service['cap_drop'] == ['ALL'] and service['security_opt'] == ['no-new-privileges:true']
                assert not service.get('ports') and len(service['volumes']) in (2, 4)
            assert [v['target'] for v in broker['volumes']] == ['/broker']
            assert not any(v['type'] == 'bind' for v in auth['volumes'])
            assert set(v['target'] for v in analysis['volumes']) == {'/input', '/reports', '/broker', '/home/node/.codex'}
            assert next(v for v in analysis['volumes'] if v['target'] == '/input')['read_only']
            assert set(v['target'] for v in compare['volumes']) == {'/input', '/broker'}
            assert all(v['read_only'] for v in compare['volumes'])
            assert compare['network_mode'] == 'none' and compare['read_only'] and compare['cap_drop'] == ['ALL']
            assert '/home/node/.codex' not in {v['target'] for v in compare['volumes']}
            assert '/reports' not in {v['target'] for v in compare['volumes']}
            assert '/home/node/.codex' not in {v['target'] for v in compare['volumes']}
            assert '/reports' not in {v['target'] for v in compare['volumes']}
            run('up', '-d', '--wait', 'broker', check=True, timeout=90)
            offline = run('run', '--rm', '-T', 'analysis', 'python3', '/opt/pixie/verify.py', '--offline', check=True, timeout=90)
            offline_result = json.loads(offline.stdout)
            assert offline_result['passed']
            # Public TLS endpoint only: no credential, prompt or message upload.
            online = run('run', '--rm', '-T', 'analysis', 'python3', '/opt/pixie/verify.py', check=True, timeout=90)
            online_result = json.loads(online.stdout)
            assert online_result['passed']
            version = run('run', '--rm', '-T', '--no-deps', 'auth', 'codex', '--version', check=True, timeout=30)
            assert '0.169.0' in version.stdout
            help_result = run('run', '--rm', '-T', '--no-deps', 'auth', 'codex', 'exec', '--help', check=True, timeout=30)
            assert '--dangerously-bypass-approvals-and-sandbox' in help_result.stdout
            shard = next(archive.rglob('*.gz'))
            shard.write_bytes(shard.read_bytes() + b'corrupt')
            corrupt = run('run', '--rm', '-T', 'analysis', 'python3', '/opt/pixie/verify.py', '--offline', timeout=90)
            assert corrupt.returncode != 0
            corrupt_result = json.loads(corrupt.stdout)
            assert not corrupt_result['checks']['archive_integrity_and_scope']
            print(json.dumps({'passed': True, 'syntheticOnly': True, 'composeBoundaries': True,
                              'offline': offline_result, 'publicProviderTls': online_result,
                              'corruptArchiveRefused': True, 'codexVersion': version.stdout.strip(),
                              'loginPerformed': False, 'modelInference': False, 'discordCalls': False}, indent=2))
        finally:
            # Only this randomly named test project's newly created empty volumes.
            run('down', '--volumes', check=True, timeout=60)


if __name__ == '__main__':
    main()
