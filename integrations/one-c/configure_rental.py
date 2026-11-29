"""Apply an explicit rental-native mapping; never creates vendor master data.

Run only by the native 1C session owner. No HTTP business messages are delivered;
QueueAll creates durable native outbox rows after all selected mappings succeed.
"""
import argparse
import json
from pathlib import Path
import sys

from wirehouse_bridge import BridgeError, Config, Native, Transport, load_env, parse_json


def configure(config, data, *, native=None, transport=None):
    config.validate()
    if config.adapter_profile != "rentestate30":
        raise BridgeError("ADAPTER_PROFILE_REQUIRED")
    if (not isinstance(data, dict) or set(data) - {"profile", "accounts", "meters", "finance", "meterBindings"}
            or not {"profile", "accounts", "meters"}.issubset(data)
            or not isinstance(data["profile"], dict)):
        raise BridgeError("INVALID_MAPPING_FILE")
    for key in ["accounts", "meters", "finance", "meterBindings"]:
        values = data.get(key, [])
        if not isinstance(values, list) or len(values) > 10000 or any(not isinstance(row, dict) for row in values):
            raise BridgeError("INVALID_MAPPING_FILE")
    if not data["accounts"]:
        raise BridgeError("INVALID_MAPPING_FILE")
    transport = transport if transport is not None else Transport(config)
    remote = transport.call("/capabilities")
    if (remote.get("sourceId") != config.source_id or remote.get("environment") != config.environment
            or remote.get("schemaVersion") != 1
            or any(kind not in remote.get("incomingKinds", []) for kind in
                   ["properties", "units", "tenants", "leases", "meters", "accounts", "statements"])):
        raise BridgeError("CAPABILITIES_MISMATCH")
    owned = native is None
    native = native if native is not None else Native(config)
    try:
        info = parse_json(native.call("AdapterInfo"))
        if (info.get("supportsSourceProfiles") is not True or info.get("nativeProfile") != "rentestate30"
                or info.get("schemaVersion") != 1 or info.get("nativeProfileReady") is not True):
            raise BridgeError("ADAPTER_PROFILE_MISMATCH")
        source, environment = config.source_id, config.environment
        encoded = lambda value: json.dumps(value, ensure_ascii=False, allow_nan=False)
        native.call("ConfigureSource", source, environment)
        native.call("ConfigureRentalSource", source, environment, encoded(data["profile"]))
        for row in data["accounts"]:
            native.call("PutAccount", source, environment, encoded(row))
        for row in data["meters"]:
            native.call("PutMeter", source, environment, encoded(row))
        for row in data.get("finance", []):
            if set(row) != {"accountExternalId", "settings"}:
                raise BridgeError("INVALID_MAPPING_FILE")
            native.call("PutFinance", source, environment, row["accountExternalId"], encoded(row["settings"]))
        for row in data.get("meterBindings", []):
            if set(row) != {"externalId", "accountExternalId", "validFrom"}:
                raise BridgeError("INVALID_MAPPING_FILE")
            native.call("SetMeterAccount", source, environment, row["externalId"], row["accountExternalId"], row["validFrom"])
        native.call("SourceAdapterInfo", source, environment)
        native.call("QueueAll", source, environment)
        return {"status": "configured", "nativeProfile": "rentestate30", "accounts": len(data["accounts"]),
                "meters": len(data["meters"]), "delivery": "queued"}
    finally:
        if owned:
            native.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--env-file", type=Path, required=True)
    parser.add_argument("--mapping", type=Path, required=True)
    args = parser.parse_args()
    try:
        load_env(args.env_file)
        result = configure(Config.from_env(), parse_json(args.mapping.read_text(encoding="utf-8-sig")))
        print(json.dumps(result))
        return 0
    except BridgeError as error:
        print(json.dumps({"status": "failed", "code": str(error)}))
        return 1
    except Exception:
        print(json.dumps({"status": "failed", "code": "RENTAL_CONFIGURATION_FAILED"}))
        return 1


if __name__ == "__main__":
    sys.exit(main())
