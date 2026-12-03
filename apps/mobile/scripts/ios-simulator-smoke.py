"""Install the CI build on each available supported iOS major and retain the screen."""
import argparse
import json
import re
import subprocess
import time
from pathlib import Path

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("major", type=int, choices=[18, 26, 27])
target_major = parser.parse_args().major
output = Path(".local/mobile")
app = output / "ios-derived/Build/Products/Debug-iphonesimulator/App.app"
bundle = json.loads((output / "app/build-manifest.json").read_text())["appId"]
def sim(*arguments):
    return subprocess.check_output(["xcrun", "simctl", *map(str, arguments)], text=True).strip()

devices = json.loads(sim("list", "devices", "available", "-j"))["devices"]
targets = {}
for runtime, rows in devices.items():
    match = re.search(r"\.iOS-(\d+(?:-\d+)*)$", runtime)
    if not match:
        continue
    version = tuple(map(int, match[1].split("-")))
    choices = [d for d in rows if d.get("isAvailable") and d["name"].startswith("iPhone")]
    if choices and version[0] == target_major and version > targets.get(version[0], ((),))[0]:
        targets[version[0]] = (version, choices[0])
if not targets:
    raise RuntimeError(f"No iPhone simulator for required iOS {target_major}")
for major, (version, device) in sorted(targets.items()):
    udid = device["udid"]
    try:
        sim("bootstatus", udid, "-b")
        sim("install", udid, app)
        pid = sim("launch", udid, bundle).split(":")[-1].strip()
        assert pid.isdecimal()
        time.sleep(5)
        processes = sim("spawn", udid, "launchctl", "list")
        assert any(row.split()[:1] == [pid] and bundle in row for row in processes.splitlines()), "App exited after launch"
        sim("io", udid, "screenshot", output / f"ios-{major}-startup.png")
        print("Started", bundle, "on", device["name"], ".".join(map(str, version)), flush=True)
    finally:
        if device["state"] != "Booted":
            sim("shutdown", udid)
