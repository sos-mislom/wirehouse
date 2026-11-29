"""Reuse a matching open 1C Automation client; never create another session.

This watcher is an interactive Windows-session helper, not a cluster job or a
24/7 service. A missing ROT entry pauses exchange without a Connect fallback.
"""
import argparse
import ctypes
from ctypes import wintypes
import json
import os
from pathlib import Path
import sys
import time
from datetime import datetime, timezone

from native_connection import normalize_infobase_identity
from wirehouse_bridge import BridgeError, Config, Native, Worker, native_connection_string, read_env


class AttachedExchange:
    def __init__(self, configs, *, native_factory=Native, worker_factory=Worker):
        if not configs:
            raise BridgeError("WATCHER_SOURCE_REQUIRED")
        self.configs = tuple(configs)
        self.native_factory, self.worker_factory = native_factory, worker_factory
        self.native = None
        self.workers = []
        identities, sources = set(), set()
        for config in self.configs:
            config.validate()
            if config.connection_mode != "attach":
                raise BridgeError("WATCHER_ATTACH_REQUIRED")
            identities.add(normalize_infobase_identity(native_connection_string(config)))
            key = (config.base_url.rstrip("/"), config.source_id)
            if key in sources:
                raise BridgeError("WATCHER_DUPLICATE_SOURCE")
            sources.add(key)
        if len(identities) != 1 or len({c.environment for c in self.configs}) != 1:
            raise BridgeError("WATCHER_INFOBASE_MISMATCH")

    def close(self):
        self.workers = []
        if self.native is not None:
            self.native.close()  # Releases only our reference; never Quit().
            self.native = None

    def tick(self):
        try:
            if self.native is None:
                self.native = self.native_factory(self.configs[0])
                self.workers = [self.worker_factory(c, native=self.native) for c in self.configs]
            # Validate every source before any QueueAll/claim on this pass.
            for worker in self.workers:
                worker.verify()
            results = [worker.run_once() for worker in self.workers]
            return {"status": "failed" if any(r["rejected"] for r in results) else "ok",
                    "sources": len(results),
                    "trace_ids": [w.trace_id for w in self.workers if getattr(w, "trace_id", None)],
                    **{key: sum(r[key] for r in results) for key in ["sent", "received", "duplicates", "rejected"]}}
        except BridgeError as error:
            self.close()
            return {"status": "paused", "code": str(error)}
        except Exception:
            self.close()
            return {"status": "paused", "code": "WATCHER_OPERATION_UNCERTAIN"}


def singleton():
    if os.name != "nt":
        raise BridgeError("WATCHER_WINDOWS_REQUIRED")
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateMutexW.argtypes = [ctypes.c_void_p, wintypes.BOOL, wintypes.LPCWSTR]
    kernel.CreateMutexW.restype = wintypes.HANDLE
    kernel.CloseHandle.argtypes = [wintypes.HANDLE]
    handle = kernel.CreateMutexW(None, False, "Local\\Wirehouse-OneC-Exchange-Watcher")
    if not handle:
        raise BridgeError("WATCHER_MUTEX_UNAVAILABLE")
    if ctypes.get_last_error() == 183:
        kernel.CloseHandle(handle)
        raise BridgeError("WATCHER_ALREADY_RUNNING")
    return kernel, handle


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--env-file", type=Path, action="append", required=True)
    parser.add_argument("--interval", type=int, default=60)
    parser.add_argument("--once", action="store_true")
    args = parser.parse_args()
    if not 15 <= args.interval <= 3600:
        parser.error("Interval must be between 15 and 3600 seconds")
    exchange = None
    kernel, handle = None, None
    def emit(value):
        if sys.stdout is not None:
            print(json.dumps(value), flush=True)
        status = {"finishedAt": datetime.now(timezone.utc).isoformat(), **value}
        for env_file in args.env_file:
            path = env_file.with_suffix(".watch.status.json")
            temporary = path.with_name(path.name + "." + str(os.getpid()) + ".tmp")
            try:
                temporary.write_text(json.dumps(status) + "\n", encoding="utf-8")
                os.replace(temporary, path)
            except OSError:
                pass  # Status failure cannot undo a committed exchange.
    try:
        configs = [Config.from_env(read_env(p)) for p in args.env_file]
        exchange = AttachedExchange(configs)
        kernel, handle = singleton()
        while True:
            value = exchange.tick()
            emit(value)
            if args.once:
                return 0 if value["status"] == "ok" else 1
            time.sleep(args.interval)
    except BridgeError as error:
        emit({"status": "paused", "code": str(error)})
        return 1
    except KeyboardInterrupt:
        return 0
    finally:
        if exchange is not None:
            exchange.close()
        if handle is not None:
            kernel.CloseHandle(handle)


if __name__ == "__main__":
    sys.exit(main())
