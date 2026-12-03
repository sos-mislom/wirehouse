#!/usr/bin/env python3
"""Switch only the two active Bytrix sites to an explicit private access log."""
import os
from pathlib import Path
import re
import subprocess
import tempfile


FILES = {
    "wirehouse.conf": {"wirehouse.92.118.115.96.nip.io", "sklad-kontur.92.118.115.96.nip.io"},
    "wirehouse-bytrix.conf": {"bytrix.ru", "www.bytrix.ru"},
}
FORMAT = "wirehouse_minimal"
ACCESS = "/var/log/nginx/wirehouse.access.log " + FORMAT
DECLARATION = re.compile(r"(?m)^log_format wirehouse_minimal [^\n]+;[ \t]*\n")
SERVER = re.compile(r"(?ms)^server[ \t]*\{[ \t]*\n.*?^\}[ \t]*(?=\r?$)")
NAME = re.compile(r"(?m)^(?P<i>[ \t]+)server_name[ \t]+(?P<names>[^;\n]+);[ \t]*$")
LOG = re.compile(r"(?m)^(?P<i>[ \t]+)access_log[ \t]+(?P<args>[^;\n]+);(?P<comment>[ \t]*(?:#[^\n]*)?)$")
ERROR = re.compile(r"(?m)^(?P<i>[ \t]+)error_log[ \t]+[^;\n]+;(?P<comment>[ \t]*(?:#[^\n]*)?)$")


def render(sources, declaration):
    result = {}
    for filename, allowed in FILES.items():
        source = DECLARATION.sub("", sources[filename])
        seen = set()

        def private_server(match):
            block = match.group()
            names = list(NAME.finditer(block))
            if len(names) != 1:
                raise ValueError(f"{filename}: unexpected server_name layout")
            name = names[0]
            local = set(name["names"].split())
            if not local or local - allowed:
                raise ValueError(f"{filename}: includes an unrelated hostname")
            seen.update(local)
            logs = list(LOG.finditer(block))
            if len(logs) != len(re.findall(r"(?m)^\s*access_log\b", block)):
                raise ValueError(f"{filename}: unsupported access_log layout")
            if not any(log["i"] == name["i"] for log in logs):
                block = block[:name.end()] + "\n" + name["i"] + "access_log " + ACCESS + ";" + block[name.end():]
            def replace(log):
                args = "off" if log["args"].strip() == "off" and log["i"] != name["i"] else ACCESS
                return f'{log["i"]}access_log {args};{log["comment"]}'
            block = LOG.sub(replace, block)
            errors = list(ERROR.finditer(block))
            if len(errors) != len(re.findall(r"(?m)^\s*error_log\b", block)):
                raise ValueError(f"{filename}: unsupported error_log layout")
            if not any(log["i"] == name["i"] for log in errors):
                position = NAME.search(block).end()
                block = block[:position] + "\n" + name["i"] + "error_log /dev/null;" + block[position:]
            return ERROR.sub(lambda m: f'{m["i"]}error_log /dev/null;{m["comment"]}', block)

        result[filename] = SERVER.sub(private_server, source)
        if seen != allowed or len(SERVER.findall(source)) != len(re.findall(r"(?m)^[ \t]*server[ \t]*\{", source)):
            raise ValueError(f"{filename}: unexpected site layout")
    # Debian loads sites-enabled/* in filename order. nginx resolves the log
    # format at parse time, so declaring it in the later site would fail.
    first = min(FILES)
    result[first] = declaration + result[first]
    return result


def write_atomic(path, text):
    original = path.stat()
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as handle:
        temp = Path(handle.name)
    try:
        temp.write_bytes(text.encode("utf-8"))
        if hasattr(os, "chown"):
            os.chown(temp, original.st_uid, original.st_gid)
        os.chmod(temp, original.st_mode & 0o777)
        os.replace(temp, path)
    finally:
        temp.unlink(missing_ok=True)


def switch(sites, declaration, validate, reload_nginx):
    sources = {name: (sites / name).read_bytes().decode("utf-8") for name in FILES}
    candidates = render(sources, declaration)
    changed = [name for name in FILES if candidates[name] != sources[name]]
    validate()
    if not changed:
        return False
    written = []
    reloading = False
    try:
        for name in changed:
            write_atomic(sites / name, candidates[name])
            written.append(name)
        validate()
        reloading = True
        reload_nginx()
    except BaseException:
        for name in reversed(written):
            write_atomic(sites / name, sources[name])
        validate()
        if reloading:
            reload_nginx()
        raise
    return True


def main():
    import fcntl
    sites = Path("/etc/nginx/sites-available")
    enabled = Path("/etc/nginx/sites-enabled")
    with Path("/opt/wirehouse/.deploy.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        for name in FILES:
            path = sites / name
            if path.is_symlink() or not path.is_file() or (enabled / name).resolve() != path:
                raise SystemExit(f"Unexpected active site: {name}")
        template = Path(__file__).with_name("nginx.wirehouse.conf").read_text()
        declaration, = DECLARATION.findall(template)
        def validate():
            subprocess.run(["nginx", "-t"], check=True)
        def reload_nginx():
            subprocess.run(["systemctl", "reload", "nginx"], check=True)
        changed = switch(sites, declaration, validate, reload_nginx)
        print("Private access logs enabled." if changed else "Private access logs already active.")


if __name__ == "__main__":
    main()
