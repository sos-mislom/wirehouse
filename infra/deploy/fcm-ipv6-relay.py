"""Private, fixed-destination Google transport; TLS stays verified upstream."""
import http.client
import http.server
import ipaddress
import os
import socket
import socketserver
import ssl


class IPv6HTTPS(http.client.HTTPSConnection):
    def connect(self):
        addresses = socket.getaddrinfo(self.host, self.port, socket.AF_INET6,
                                       socket.SOCK_STREAM)
        connection = socket.socket(socket.AF_INET6, socket.SOCK_STREAM)
        connection.settimeout(self.timeout)
        try:
            connection.connect(addresses[0][4])
            self.sock = ssl.create_default_context().wrap_socket(
                connection, server_hostname=self.host)
        except Exception:
            connection.close()
            raise


class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass  # Request paths, headers, credentials and bodies never enter logs.

    def do_POST(self):
        allowed = ipaddress.ip_network(os.environ['WIREHOUSE_RELAY_NETWORK'])
        if ipaddress.ip_address(self.client_address[0]) not in allowed:
            self.send_error(403)
            return
        destinations = {
            '/oauth/token': ('oauth2.googleapis.com', '/token'),
            '/v1/projects/sklad-kontur/messages:send':
                ('fcm.googleapis.com', self.path),
        }
        if self.path not in destinations:
            self.send_error(404)
            return
        try:
            size = int(self.headers.get('Content-Length', '0'))
        except ValueError:
            size = -1
        if not 0 < size <= 65536:
            self.send_error(413)
            return
        self.connection.settimeout(15)
        body = self.rfile.read(size)
        headers = {'Content-Type': self.headers.get('Content-Type', 'application/json')}
        if self.headers.get('Authorization'):
            headers['Authorization'] = self.headers['Authorization']
        host, path = destinations[self.path]
        upstream = IPv6HTTPS(host, timeout=8)
        try:
            upstream.request('POST', path, body=body, headers=headers)
            response = upstream.getresponse()
            data = response.read(1024 * 1024 + 1)
            if len(data) > 1024 * 1024:
                raise ValueError('response too large')
            self.send_response(response.status)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(data)))
            self.end_headers()
            self.wfile.write(data)
        except Exception:
            self.send_error(502, 'Google transport unavailable')
        finally:
            upstream.close()


class Server(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True


if __name__ == '__main__':
    Server((os.environ['WIREHOUSE_RELAY_BIND'], 18047), Handler).serve_forever()
