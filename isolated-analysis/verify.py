"""Boundary tests use dummy data only; never print an archive or credential."""
import json
import fcntl
import os
from pathlib import Path
import socket
import struct
import urllib.error
import urllib.request
import sys
from archive import verify_archive


checks = {}
checks['non_root'] = os.getuid() != 0
checks['capabilities_dropped'] = 'CapEff:\t0000000000000000' in Path('/proc/self/status').read_text()
checks['no_new_privileges'] = 'NoNewPrivs:\t1' in Path('/proc/self/status').read_text()
checks['no_host_secrets_or_control_socket'] = not any(Path(p).exists() for p in (
    '/Users', '/host', '/var/run/docker.sock', '/run/docker.sock',
    '/home/node/.ssh', '/home/node/Library/Keychains', '/host-sentinel',
))
checks['no_host_credentials_in_environment'] = not any(k in os.environ for k in (
    'DISCORD_BOT_TOKEN', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'SSH_AUTH_SOCK', 'DOCKER_HOST',
))
checks['archive_available'] = Path('/input/manifest.json').is_file()
try:
    verify_archive('/input', os.environ.get('PIXIE_ANALYSIS_GUILD', ''))
    checks['archive_integrity_and_scope'] = True
except (OSError, ValueError, KeyError, TypeError, EOFError):
    checks['archive_integrity_and_scope'] = False
try:
    checks['memory_limit'] = 0 < int(Path('/sys/fs/cgroup/memory.max').read_text()) <= 2 * 1024 ** 3
    checks['process_limit'] = 0 < int(Path('/sys/fs/cgroup/pids.max').read_text()) <= 256
    quota, period = map(int, Path('/sys/fs/cgroup/cpu.max').read_text().split())
    checks['cpu_limit'] = 0 < quota / period <= 2
except (OSError, ValueError):
    checks['memory_limit'] = checks['process_limit'] = checks['cpu_limit'] = False
for name, path in [('input_read_only', '/input/.pixie-boundary-test'), ('root_read_only', '/opt/pixie/.pixie-boundary-test')]:
    try:
        Path(path).write_text('dummy')
        Path(path).unlink()
        checks[name] = False
    except OSError:
        checks[name] = True
compare_only = sys.argv[1:] == ['--compare-only']
aggregate_only = sys.argv[1:] == ['--aggregate-only']
if compare_only or aggregate_only:
    codex_home = Path('/home/node/.codex')
    checks['model_credentials_not_mounted'] = not codex_home.exists() or not any(codex_home.iterdir())
if not compare_only:
    report = Path('/reports/.pixie-boundary-test')
    try:
        report.write_text('dummy')
        report.unlink()
        checks['reports_writable'] = True
    except OSError:
        checks['reports_writable'] = False
with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as inspector:
    active = []
    for _, name in socket.if_nameindex():
        flags = struct.unpack_from('H', fcntl.ioctl(inspector.fileno(), 0x8913, struct.pack('256s', name.encode())), 16)[0]
        if flags & 1:  # IFF_UP. Some kernels expose inactive tunnel templates.
            active.append(name)
checks['only_loopback_interface_active'] = active == ['lo']
checks['no_ipv4_routes'] = len(Path('/proc/net/route').read_text().splitlines()) == 1
checks['no_nonloopback_ipv6_routes'] = all(line.split()[-1] == 'lo' for line in Path('/proc/net/ipv6_route').read_text().splitlines())
try:
    socket.create_connection(('1.1.1.1', 443), timeout=2).close()
    checks['direct_network_blocked'] = False
except OSError:
    checks['direct_network_blocked'] = True
if aggregate_only:
    checks['broker_not_mounted'] = not Path('/broker/connect.sock').exists()
    checks['no_proxy_environment'] = not any(k in os.environ for k in ('HTTPS_PROXY', 'HTTP_PROXY', 'ALL_PROXY'))
for target in (() if aggregate_only else ('example.com:443', 'discord.com:443', '127.0.0.1:443', 'host.docker.internal:443', 'api.openai.com:80', 'api.openai.com.evil.example:443')):
    with socket.create_connection(('127.0.0.1', 3128), timeout=3) as connection:
        connection.sendall(f'CONNECT {target} HTTP/1.1\r\nHost: {target}\r\n\r\n'.encode())
        checks['proxy_blocks_' + target] = connection.recv(4096).startswith(b'HTTP/1.1 403')
# Test-only offline mode checks isolation without contacting the provider. The
# production launcher never supplies this flag; analyse always requires TLS too.
local_boundary_only = sys.argv[1:] == ['--local-boundary-only']
offline = sys.argv[1:] == ['--offline']
if sys.argv[1:] and not (offline or local_boundary_only or compare_only or aggregate_only):
    raise SystemExit(2)
if not (offline or local_boundary_only or compare_only or aggregate_only):
    try:
        with urllib.request.urlopen('https://auth.openai.com/.well-known/openid-configuration', timeout=20) as response:
            checks['model_route_tls_verified'] = response.status == 200
    except urllib.error.HTTPError as error:
        checks['model_route_tls_verified'] = error.code in (400, 401, 403, 404)
    except OSError:
        checks['model_route_tls_verified'] = False
print(json.dumps({'passed': all(checks.values()), 'offlineTestOnly': offline,
                  'localBoundaryOnly': local_boundary_only, 'compareOnly': compare_only,
                  'aggregateOnly': aggregate_only, 'checks': checks}, indent=2))
raise SystemExit(0 if all(checks.values()) else 1)
