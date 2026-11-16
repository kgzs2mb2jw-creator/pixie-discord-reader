"""HTTPS CONNECT broker. No arbitrary proxying, DNS targets or HTTP redirects."""
import ipaddress
import os
import select
import socket
import socketserver

# Exact hostnames only. No wildcard domains and no package registries or Discord.
ALLOWED = frozenset({'chatgpt.com', 'auth.openai.com', 'api.openai.com'})


class Handler(socketserver.StreamRequestHandler):
    def handle(self):
        self.request.settimeout(15)
        try:
            line = self.rfile.readline(4097)
            if len(line) > 4096:
                return
            fields = line.decode('ascii').strip().split()
            if len(fields) != 3:
                return
            method, target, version = fields
            size = 0
            while True:
                header = self.rfile.readline(4097)
                size += len(header)
                if size > 16384 or len(header) > 4096 or not header:
                    return
                if header == b'\r\n':
                    break
            if method != 'CONNECT' or version not in ('HTTP/1.0', 'HTTP/1.1') or target not in {h + ':443' for h in ALLOWED}:
                self.wfile.write(b'HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n')
                return
            host = target[:-4]
            upstream = None
            # Resolve once and connect to that checked IP, preventing DNS rebinding
            # to loopback, private hosts or metadata addresses.
            for family, kind, proto, _, address in socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM):
                if not ipaddress.ip_address(address[0]).is_global:
                    continue
                candidate = socket.socket(family, kind, proto)
                candidate.settimeout(10)
                try:
                    candidate.connect(address)
                    upstream = candidate
                    break
                except OSError:
                    candidate.close()
            if upstream is None:
                self.wfile.write(b'HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n')
                return
            self.wfile.write(b'HTTP/1.1 200 Connection Established\r\n\r\n')
            self.wfile.flush()
            self.request.settimeout(None)
            upstream.settimeout(None)
            with upstream:
                while True:
                    ready, _, _ = select.select([self.request, upstream], [], [], 120)
                    if not ready:
                        return
                    for source in ready:
                        data = source.recv(65536)
                        if not data:
                            return
                        (upstream if source is self.request else self.request).sendall(data)
        except (OSError, ValueError, UnicodeError):
            return


class Server(socketserver.ThreadingUnixStreamServer):
    daemon_threads = True
    request_queue_size = 32


if __name__ == '__main__':
    path = '/broker/connect.sock'
    if os.path.lexists(path):
        os.unlink(path)
    with Server(path, Handler) as server:
        os.chmod(path, 0o666)
        server.serve_forever()
