#!/usr/bin/env python3
"""Write a new nginx vhost candidate. Leave the live vhost untouched."""
import argparse
from pathlib import Path


def render(source):
    plain = "proxy_pass http://127.0.0.1:18044"
    if plain not in source:
        raise ValueError("No expected Bytrix upstream in the supplied vhost")
    secure = ("proxy_ssl_verify on; proxy_ssl_server_name on; proxy_ssl_name api; "
              "proxy_ssl_trusted_certificate /opt/wirehouse/tls/api/ca.crt; "
              "proxy_ssl_verify_depth 3; proxy_pass https://127.0.0.1:18044")
    return source.replace(plain, secure)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    candidate = render(args.source.read_text())
    with args.output.open("x") as output:
        output.write(candidate)
