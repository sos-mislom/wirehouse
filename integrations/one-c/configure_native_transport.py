"""Provision the native exchange from a private env; default is a no-COM plan.

One explicitly authorized installer session, never a polling COM connection.
Runtime execution belongs to the native scheduled job or Enterprise form.
"""
import argparse
import json
from pathlib import Path
import sys
import uuid
from urllib.parse import urlsplit

from wirehouse_bridge import Config, Native, BridgeError, read_env, parse_json


def settings(config, *, enabled=False, display_name=""):
    config.validate()
    try:
        if str(uuid.UUID(config.source_id)) != config.source_id:
            raise ValueError()
    except (ValueError, TypeError, AttributeError):
        raise BridgeError("INVALID_SOURCE_ID") from None
    if type(enabled) is not bool:
        raise BridgeError("INVALID_EXCHANGE_ENABLED")
    url = urlsplit(config.base_url)
    port = url.port or (443 if url.scheme == "https" else 80)
    if config.environment == "production":
        if url.hostname != "sklad-kontur.92.118.115.96.nip.io" or url.scheme != "https" or port != 443:
            raise BridgeError("EXCHANGE_PRODUCTION_ORIGIN_REQUIRED")
    elif url.hostname != "127.0.0.1" or url.scheme != "http" or port != 5499:
        raise BridgeError("EXCHANGE_TEST_LOOPBACK_REQUIRED")
    if url.path not in {"", "/"} or url.query or url.fragment:
        raise BridgeError("INVALID_EXCHANGE_ORIGIN")
    if not isinstance(display_name, str) or len(display_name) > 100 or display_name.strip() != display_name:
        raise BridgeError("INVALID_EXCHANGE_NAME")
    return {"sourceId": config.source_id, "environment": config.environment,
            "host": url.hostname, "port": port, "secure": url.scheme == "https",
            "enabled": enabled, "displayName": display_name}


def provision(native, config, desired, *, schedule=None, interval=60):
    if desired != settings(config, enabled=desired.get("enabled"), display_name=desired.get("displayName")):
        raise BridgeError("EXCHANGE_CONFIGURATION_IDENTITY_MISMATCH")
    if schedule is not None and (type(schedule) is not bool or type(interval) is not int or not 60 <= interval <= 3600):
        raise BridgeError("INVALID_EXCHANGE_SCHEDULE")
    info = parse_json(native.call("SourceAdapterInfo", config.source_id, config.environment))
    if not isinstance(info, dict) or not info.get("nativeProfileReady") or not info.get("supportsSourceProfiles") or info.get("nativeProfile") != config.adapter_profile:
        raise BridgeError("ADAPTER_PROFILE_MISMATCH")
    native.call("ConfigureNativeTransport", desired["sourceId"], desired["environment"], desired["host"], desired["port"], desired["secure"], config.token, desired["enabled"], desired["displayName"])
    if schedule is not None:
        native.call("EnableNativeSchedule", schedule, interval)
    return {"status": "configured", **desired, "nativeProfile": info["nativeProfile"],
            "scheduleChanged": schedule is not None, "runtimePassClaimed": False,
            "runtimeConnectionPolicy": "native-job-without-polling-COM"}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--env-file", type=Path, required=True)
    parser.add_argument("--display-name", default="")
    parser.add_argument("--enabled", action="store_true")
    parser.add_argument("--schedule", choices=["on", "off"])
    parser.add_argument("--interval", type=int, default=60)
    parser.add_argument("--connection-mode", choices=["attach", "batch"])
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    values = read_env(args.env_file)
    if args.connection_mode:
        values["ONE_C_CONNECTION_MODE"] = args.connection_mode
    config = Config.from_env(values)
    desired = settings(config, enabled=args.enabled, display_name=args.display_name)
    if not 60 <= args.interval <= 3600:
        raise BridgeError("INVALID_EXCHANGE_SCHEDULE")
    if not args.apply:
        print(json.dumps({"status": "planned", **desired, "nativeCalls": 0, "schedule": args.schedule, "interval": args.interval}))
        return
    native = Native(config)
    try:
        result = provision(native, config, desired, schedule=None if args.schedule is None else args.schedule == "on", interval=args.interval)
        print(json.dumps(result))
    finally:
        native.close()


if __name__ == "__main__":
    try:
        main()
    except BridgeError as error:
        print(json.dumps({"status": "failed", "code": str(error), "runtimePassClaimed": False}))
        sys.exit(1)
    except Exception:
        print(json.dumps({"status": "failed", "code": "NATIVE_TRANSPORT_SETUP_UNCERTAIN", "runtimePassClaimed": False}))
        sys.exit(1)
