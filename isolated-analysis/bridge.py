"""Expose the model-only Unix broker on container loopback; never on the host."""
import os
import select
import socket
import socketserver
import subprocess
import sys
import threading


def relay(left, right):
    with left, right:
        while True:
            ready, _, _ = select.select([left, right], [], [], 120)
            if not ready:
                return
            for source in ready:
                data = source.recv(65536)
                if not data:
                    return
                (right if source is left else left).sendall(data)


class Forward(socketserver.BaseRequestHandler):
    def handle(self):
        try:
            remote = socket.socket(socket.AF_UNIX)
            remote.connect('/broker/connect.sock')
            relay(self.request, remote)
        except OSError:
            return


class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True


if __name__ == '__main__':
    server = Server(('127.0.0.1', 3128), Forward)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    # No inherited host configuration is mounted. Force the file-based credential
    # store so a container login never asks for the macOS Keychain.
    command = sys.argv[1:]
    if command and command[0] == 'codex':
        command[1:1] = ['-c', 'cli_auth_credentials_store="file"']
    result = subprocess.run(command, check=False)
    server.shutdown()
    sys.exit(result.returncode)
