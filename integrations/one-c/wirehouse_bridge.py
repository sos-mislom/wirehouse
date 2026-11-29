"""Local Windows agent. Credentials are read from environment, never CLI arguments.

Python 3 + pywin32, installed 64-bit 1C COMConnector and WirehouseExchange CFE.
The agent runs one bounded pass; Windows Task Scheduler supplies the schedule.
"""
from dataclasses import dataclass
import argparse
import ipaddress
import json
import math
import os
from pathlib import Path
import re
import ssl
import sys
import uuid
from datetime import datetime, timezone
from native_connection import connect_native, NativeConnectionError
import urllib.error
import urllib.parse
import urllib.request


class BridgeError(Exception):
    """A deliberately non-sensitive public error code."""


def parse_json(raw):
    def pairs(items):
        result = {}
        for key, value in items:
            if key in result:
                raise BridgeError("DUPLICATE_JSON_KEY")
            result[key] = value
        return result
    try:
        return json.loads(raw, object_pairs_hook=pairs,
                          parse_constant=lambda _: (_ for _ in ()).throw(BridgeError("NONFINITE_JSON")))
    except (ValueError, TypeError, UnicodeError) as error:
        raise BridgeError("INVALID_JSON") from error


@dataclass(frozen=True)
class Config:
    base_url: str
    source_id: str
    environment: str
    token: str
    database: str
    user: str = ""
    password: str = ""
    server: str = ""
    infobase: str = ""
    adapter_profile: str = ""
    connection_mode: str = "attach"

    @classmethod
    def from_env(cls, values=None):
        values = os.environ if values is None else values
        result = cls(*(values.get(name, "") for name in [
            "ONE_C_CRM_URL", "ONE_C_SOURCE_ID", "ONE_C_ENVIRONMENT", "ONE_C_SOURCE_TOKEN",
            "ONE_C_DATABASE", "ONE_C_USER", "ONE_C_PASSWORD",
            "ONE_C_SERVER", "ONE_C_INFOBASE", "ONE_C_ADAPTER_PROFILE",
        ]), connection_mode=values.get("ONE_C_CONNECTION_MODE", "attach"))
        result.validate()
        return result

    def validate(self):
        if self.adapter_profile not in {"", "bp30", "rentestate30"}:
            raise BridgeError("INVALID_ADAPTER_PROFILE")
        if self.connection_mode not in {"attach", "batch"}:
            raise BridgeError("NATIVE_CONNECTION_MODE_INVALID")
        if self.environment not in {"test", "production"}:
            raise BridgeError("INVALID_ENVIRONMENT")
        if not re.fullmatch(r"[A-Za-z0-9-]{1,100}", self.source_id):
            raise BridgeError("INVALID_SOURCE_ID")
        if len(self.token) < 32 or any(c.isspace() for c in self.token):
            raise BridgeError("INVALID_SOURCE_TOKEN")
        url = urllib.parse.urlsplit(self.base_url)
        if not url.hostname or url.username or url.password or url.query or url.fragment:
            raise BridgeError("INVALID_CRM_URL")
        try:
            loopback = ipaddress.ip_address(url.hostname).is_loopback
        except ValueError:
            loopback = url.hostname == "localhost"
        if url.scheme != "https" and not (url.scheme == "http" and self.environment == "test" and loopback):
            raise BridgeError("HTTPS_REQUIRED")
        if self.server or self.infobase:
            if self.database or not re.fullmatch(r"[A-Za-z0-9_.-]+(?::\d{1,5})?", self.server) or not self.infobase.strip() or len(self.infobase)>128 or any(ord(c)<32 for c in self.infobase):
                raise BridgeError("INVALID_SERVER_DATABASE")
        elif not self.database or not (Path(self.database) / "1Cv8.1CD").is_file():
            raise BridgeError("FILE_DATABASE_NOT_FOUND")


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        # Never forward the per-source Bearer key to another origin or path.
        raise BridgeError("REDIRECT_REJECTED")


class Transport:
    def __init__(self, config):
        self.config = config
        self.trace_id = uuid.uuid4().hex
        context = ssl.create_default_context()
        context.minimum_version = ssl.TLSVersion.TLSv1_2
        self.opener = urllib.request.build_opener(
            NoRedirect(), urllib.request.HTTPSHandler(context=context),
        )

    def set_trace(self, trace_id):
        if not isinstance(trace_id, str) or not re.fullmatch(r"[0-9a-f]{32}", trace_id):
            raise BridgeError("INVALID_EXCHANGE_TRACE_ID")
        self.trace_id = trace_id

    def call(self, suffix, data=None):
        request = urllib.request.Request(
            self.config.base_url.rstrip("/") + "/api/integrations/accounting/" + self.config.source_id + suffix,
            method="GET" if data is None else "POST",
            data=None if data is None else json.dumps(data, ensure_ascii=False, allow_nan=False).encode("utf-8"),
            headers={"Authorization": "Bearer " + self.config.token, "Content-Type": "application/json", "Accept": "application/json", "X-Trace-ID": self.trace_id},
        )
        try:
            with self.opener.open(request, timeout=30) as response:
                body = response.read(4 * 1024 * 1024 + 1)
                if len(body) > 4 * 1024 * 1024:
                    raise BridgeError("RESPONSE_TOO_LARGE")
                return parse_json(body)
        except urllib.error.HTTPError as error:
            # Response bodies and URLs may contain private values. Keep only code.
            raise BridgeError("CRM_HTTP_" + str(error.code)) from error
        except (urllib.error.URLError, TimeoutError, OSError) as error:
            raise BridgeError("CRM_UNAVAILABLE") from error


SEMANTIC_ERRORS = {
    "SOURCE_NOT_CONFIGURED", "ENVIRONMENT_MISMATCH", "UNSUPPORTED_KIND", "UNSUPPORTED_SCHEMA",
    "INVALID_OBJECT", "INVALID_FIELDS", "INVALID_TEXT", "INVALID_NUMBER", "INVALID_DATE",
    "INVALID_DATE_RANGE", "MESSAGE_CONFLICT", "SUBMISSION_CONFLICT", "METER_NOT_FOUND",
    "ACCOUNT_NOT_FOUND", "METER_ACCOUNT_MISMATCH", "ACCOUNT_NOT_ACTIVE", "DECREASING_READING",
    "PERIOD_ALREADY_RECEIVED", "PREVIOUS_READING_CONFLICT",
    "BP_CONTRACT_NOT_FOUND", "BP_CONTRACT_DELETED", "BP_CONTRACT_CLOSED",
    "INVALID_MONEY", "INVALID_VERSION", "INVALID_RESULT_VERSION", "INVALID_ACT_LINES",
    "ACT_TOTAL_MISMATCH", "WORK_EVENT_CONFLICT",
    "INVALID_METER_REGISTRATION",
}
CONFIG_ERRORS = {"INVALID_VERSION", "INVALID_ACCOUNT_STATUS", "INVALID_ACTIVE_FLAG", "STALE_VERSION", "VERSION_CONFLICT", "ACCOUNT_CONTRACT_IMMUTABLE", "METER_IDENTITY_IMMUTABLE", "ENVIRONMENT_IMMUTABLE", "ACCOUNT_BATCH_SIZE", "OUTGOING_NOT_FOUND", "ALREADY_CONFIRMED", "OUTGOING_NOT_RETRYABLE"}
CONFIG_ERRORS |= {"CATALOG_BATCH_SIZE", "BP_COUNTERPARTY_NOT_FOUND", "BP_ORGANIZATION_NOT_FOUND", "ACCOUNTING_ACCOUNT_NOT_FOUND", "ACCOUNT_ORGANIZATION_MISMATCH", "FINANCE_NOT_CONFIGURED", "UNMAPPED_ACCOUNTING_MOVEMENT", "ACCOUNTING_BALANCE_MISMATCH", "DEMO_CONFIRMATION_REQUIRED"}
CONFIG_ERRORS |= {"UNSUPPORTED_ACCOUNTING_ANALYTICS", "STATEMENT_LINE_LIMIT", "STATEMENT_PERIOD_IN_FUTURE", "STATEMENT_HISTORY_LIMIT", "ACT_DOCUMENT_CONFLICT", "ACT_DOCUMENT_NOT_FOUND", "NOMENCLATURE_NOT_CONFIGURED", "CURRENCY_NOT_CONFIGURED", "DEMO_ORGANIZATION_REQUIRED"}
CONFIG_ERRORS |= {"METER_BINDING_MONTH_REQUIRED","METER_BINDING_CONFLICT","METER_BINDING_HAS_READINGS","METER_BINDING_ORDER","DEMO_NOT_FOUND","DEMO_DOCUMENT_MISMATCH"}
CONFIG_ERRORS |= {
    "NATIVE_COMMON_ACCEPTANCE_TEST_ONLY", "NATIVE_COMMON_METER_REQUIRED", "NATIVE_COMMON_ACCOUNT_FORBIDDEN", "NATIVE_COMMON_PREVIOUS_AMBIGUOUS",
    "NATIVE_COMMON_ALLOCATION_COUNT_UNSUPPORTED", "NATIVE_COMMON_ALLOCATION_OUTSIDE_SOURCE",
    "NATIVE_COMMON_READING_INTERVAL_AMBIGUOUS", "NATIVE_COMMON_ALLOCATION_READING_MISMATCH", "NATIVE_COMMON_ALLOCATION_MOVEMENTS_MISMATCH",
    "EXCHANGE_ADMIN_REQUIRED", "EXCHANGE_CONNECTION_IDENTITY_IMMUTABLE",
    "EXCHANGE_CONFIGURATION_NOT_SAVED", "EXCHANGE_SECRET_STORAGE_FAILED",
    "EXCHANGE_TOKEN_NOT_CONFIGURED", "EXCHANGE_PRODUCTION_ORIGIN_REQUIRED",
    "EXCHANGE_TEST_LOOPBACK_REQUIRED", "INVALID_EXCHANGE_ENABLED",
    "INVALID_EXCHANGE_NAME", "INVALID_EXCHANGE_SCHEDULE",
    "EXCHANGE_SCHEDULE_INSTANCE_REQUIRED",
    "EXCHANGE_CONFIG_BEGIN", "EXCHANGE_CONFIG_LOCK", "EXCHANGE_CONFIG_READ",
    "EXCHANGE_CONFIG_IDENTITY", "EXCHANGE_CONFIG_FIELDS", "EXCHANGE_CONFIG_WRITE",
    "EXCHANGE_CONFIG_COMMIT", "EXCHANGE_SECRET_INPUT", "EXCHANGE_SECRET_PRIVILEGE",
    "EXCHANGE_SECRET_PRIVILEGE_UNAVAILABLE", "EXCHANGE_SECRET_WRITE",
    "EXCHANGE_SECRET_READ", "EXCHANGE_SECRET_RESTORE",
}
# Only deterministic native validation failures may be negatively acknowledged.
# Unclassified COM errors remain unacknowledged for an idempotent replay.
SEMANTIC_ERRORS |= {
    "NATIVE_REFERENCE_INVALID", "NATIVE_REFERENCE_NOT_FOUND", "NATIVE_REFERENCE_DELETED",
    "NATIVE_REFERENCE_OUTSIDE_SOURCE", "NATIVE_COMMON_READING_NOT_CONFIGURED",
    "NATIVE_METER_NOT_IN_CONTRACT", "NATIVE_METER_MEMBERSHIP_AMBIGUOUS", "NATIVE_METER_COEFFICIENT_UNSUPPORTED", "NATIVE_READING_INTERVAL_AMBIGUOUS",
    "NATIVE_CONFIRMED_READING_AMBIGUOUS", "NATIVE_CONFIRMED_READING_SCOPE_MISMATCH", "NATIVE_READING_PRECISION_UNSUPPORTED",
    "NATIVE_READING_MOVEMENTS_MISMATCH",
    "SOURCE_RETIRED", "SOURCE_RETIREMENT_STATE_CHANGED", "SOURCE_RETIREMENT_CONFLICT", "SOURCE_RETIREMENT_SCOPE_LIMIT", "NATIVE_CONTRACT_ANALYTICS_REQUIRED",
    "NATIVE_PERIOD_ALREADY_RECORDED", "NATIVE_PREVIOUS_READING_CONFLICT",
    "NATIVE_READING_NOT_POSTED", "NATIVE_READING_FILLING_FAILED",
}
CONFIG_ERRORS |= {
    "ADAPTER_PROFILE_UNSUPPORTED", "ADAPTER_CONFIGURATION_MISMATCH", "ADAPTER_VERSION_UNREVIEWED",
    "ADAPTER_REQUIRED_OBJECT_MISSING", "ADAPTER_REQUIRED_FIELD_MISSING",
    "RENTAL_PROFILE_NOT_CONFIGURED", "RENTAL_PROFILE_METADATA_MISMATCH",
    "NATIVE_MASTER_DATA_OWNED_BY_PROFILE", "NATIVE_SOURCE_HISTORY_EXISTS",
    "NATIVE_PROFILE_SCOPE_IMMUTABLE", "NATIVE_PROFILE_ORGANIZATION_IMMUTABLE",
    "NATIVE_ACCOUNT_ANALYTICS_AMBIGUOUS", "UNMAPPED_RENTAL_MOVEMENT",
    "NATIVE_LEASE_DOCUMENT_NOT_POSTED", "NATIVE_LEASE_DOCUMENT_MISMATCH",
    "NATIVE_LEASE_MULTIPLE_UNITS", "NATIVE_LEASE_SERVICE_AMBIGUOUS",
    "NATIVE_RATE_NOT_SUPPORTED", "NATIVE_RATE_GRAPH_EMPTY", "NATIVE_AREA_REQUIRED",
}
CONFIG_ERRORS |= {
    "ADAPTER_CONFIGURATION_VERSION_UNSUPPORTED", "ADAPTER_SOURCE_NOT_CONFIGURED", "INVALID_RENTAL_SCOPE",
    "NATIVE_DOCUMENT_NOT_FOUND", "NATIVE_LEASE_UNIT_MISMATCH", "NATIVE_MULTI_UNIT_CONTRACT_UNSUPPORTED",
    "NATIVE_PROPERTY_AREA_MISMATCH", "NATIVE_READING_DOCUMENT_MISMATCH",
    "NATIVE_RENTAL_CONTRACT_MISMATCH", "NATIVE_RENTAL_CONTRACT_NOT_POSTED", "NATIVE_RENTAL_CONTRACT_REQUIRED",
    "NATIVE_RENT_RATE_AMBIGUOUS", "NATIVE_RENT_RATE_UNSUPPORTED", "NATIVE_RENT_SERVICE_NOT_FOUND",
    "NATIVE_SOURCE_HAS_HISTORY", "NATIVE_SOURCE_IDENTITY_IMMUTABLE", "NATIVE_UNIT_PROPERTY_MISMATCH",
    "NATIVE_SOURCE_SCOPE_CONFLICT",
    "NATIVE_CURRENCY_UNSUPPORTED", "NATIVE_RENT_PERIOD_UNSUPPORTED", "NATIVE_RENT_QUANTITY_UNSUPPORTED",
    "NATIVE_RENT_PARTIAL_AREA_UNSUPPORTED",
}
SEMANTIC_ERRORS |= {"NATIVE_READING_DOCUMENT_REJECTED"}
SEMANTIC_ERRORS |= {"NATIVE_WORK_FINANCE_NOT_CONFIGURED", "NATIVE_WORK_SERVICE_MAPPING_REQUIRED", "NATIVE_WORK_MATERIAL_MAPPING_REQUIRED", "NATIVE_WORK_UNIT_MAPPING_REQUIRED", "NATIVE_WORK_PRECISION_UNSUPPORTED", "NATIVE_WORK_VAT_MISMATCH", "NATIVE_WORK_DOCUMENT_REJECTED", "NATIVE_ACCEPTED_WORK_REQUIRED"}
SEMANTIC_ERRORS |= {
    "NATIVE_RESOURCE_SERVICE_AMBIGUOUS", "NATIVE_RESOURCE_SERVICE_NOT_CONFIGURED",
    "NATIVE_METER_TEXT_TOO_LONG", "NATIVE_METER_DOCUMENT_REJECTED", "NATIVE_METER_TARIFF_MISMATCH",
    "NATIVE_METER_NOT_COMMISSIONED",
}


def native_connection_string(config):
    def quote(text):
        return '"' + text.replace('"', '""') + '"'
    connection = ("Srvr=" + quote(config.server) + ";Ref=" + quote(config.infobase) + ";"
                  if config.server else "File=" + quote(str(Path(config.database).resolve())) + ";")
    if config.user:
        connection += "Usr=" + quote(config.user) + ";Pwd=" + quote(config.password) + ";"
    return connection


class Native:
    def __init__(self, config):
        self.handle = None
        try:
            self.handle = connect_native(native_connection_string(config), mode=config.connection_mode)
            self.database = self.handle.application
            self.module = self.database.WH_Exchange
        except NativeConnectionError as error:
            raise BridgeError(str(error)) from None
        except Exception as error:
            self.close()
            raise BridgeError("ONE_C_CONNECTION_FAILED") from None

    def close(self):
        self.module = None
        self.database = None
        if self.handle is not None:
            self.handle.close()

    def call(self, name, *args):
        try:
            return getattr(self.module, name)(*args)
        except Exception as error:
            # Surface only known domain codes; an uncertain COM failure leaves
            # the CRM message unacknowledged for a safe, idempotent replay.
            message = str(error)
            for code in sorted(SEMANTIC_ERRORS | CONFIG_ERRORS):
                if re.search(r"\b" + code + r"\b", message):
                    raise BridgeError(code) from error
            raise BridgeError("ONE_C_OPERATION_UNCERTAIN") from error


class Worker:
    def __init__(self, config, native=None, transport=None):
        config.validate()
        self.config = config
        self.native = native if native is not None else Native(config)
        self.transport = transport if transport is not None else Transport(config)

    def verify(self):
        source, environment = self.config.source_id, self.config.environment
        remote = self.transport.call("/capabilities")
        if remote.get("sourceId") != source or remote.get("environment") != environment or remote.get("schemaVersion") != 1:
            raise BridgeError("CAPABILITIES_MISMATCH")
        self.reporting = remote.get("runReports") is True
        if "accounts" not in remote.get("incomingKinds", []) or "readings" not in remote.get("outgoingKinds", []):
            raise BridgeError("CAPABILITIES_MISMATCH")
        info = parse_json(self.native.call("AdapterInfo"))
        if not isinstance(info, dict) or info.get("schemaVersion") != 1:
            raise BridgeError("ADAPTER_VERSION_MISMATCH")
        profile_aware = info.get("supportsSourceProfiles") is True
        if profile_aware:
            source_info = parse_json(self.native.call("SourceAdapterInfo", source, environment))
            if (not isinstance(source_info, dict) or source_info.get("schemaVersion") != 1
                    or source_info.get("supportsSourceProfiles") is not True
                    or source_info.get("nativeProfileReady") is not True
                    or source_info.get("nativeProfile") not in {"bp30", "rentestate30"}
                    or source_info.get("nativeProfile") != info.get("nativeProfile")):
                raise BridgeError("ADAPTER_PROFILE_MISMATCH")
            info = source_info
            expected = self.config.adapter_profile
            if (info["nativeProfile"] == "rentestate30" and expected != "rentestate30") or (expected and expected != info["nativeProfile"]):
                raise BridgeError("ADAPTER_PROFILE_MISMATCH")
        elif self.config.adapter_profile == "rentestate30":
            raise BridgeError("ADAPTER_PROFILE_REQUIRED")
        else:
            # CFE 0.4+ must not silently lose its source-specific handshake.
            version = info.get("adapterVersion", "")
            match = re.fullmatch(r"(\d+)\.(\d+)\.(\d+)", version) if isinstance(version, str) else None
            if match and tuple(map(int, match.groups())) >= (0, 4, 0):
                raise BridgeError("ADAPTER_PROFILE_REQUIRED")
        self.auto_export = info.get("autoExport") is True
        self.native_profile = info.get("nativeProfile", "bp30") if profile_aware else "bp30"
        self.native_meter_registration = (profile_aware and info.get("nativeProfile") == "rentestate30"
                                          and info.get("nativeMeterRegistrations") is True)
        if (profile_aware and info.get("nativeProfile") == "rentestate30"
                and info.get("meterRegistrations") is True and not self.native_meter_registration):
            raise BridgeError("ADAPTER_PROFILE_MISMATCH")
        if self.auto_export and any(kind not in remote.get("incomingKinds", []) for kind in info.get("outgoingKinds", [])):
            raise BridgeError("CAPABILITIES_MISMATCH")
        self.native.call("InspectState", source, environment)
        supported = info.get("incomingKinds", ["readings"])
        if not isinstance(supported, list) or "readings" not in supported:
            raise BridgeError("ADAPTER_VERSION_MISMATCH")
        self.incoming_kinds = [kind for kind in ["readings", "work_results", "work_reopened", "service_acts"]
                               if kind in supported and kind in remote.get("outgoingKinds", [])]
        version = info.get("adapterVersion", "")
        match = re.fullmatch(r"(\d+)\.(\d+)\.(\d+)", version) if isinstance(version, str) else None
        registration_supported = (info.get("meterRegistrations") is True if profile_aware
                                  else bool(match and tuple(map(int, match.groups())) >= (0, 3, 0)))
        if (self.auto_export and registration_supported
                and "meter_registrations" in remote.get("outgoingKinds", [])):
            self.incoming_kinds.append("meter_registrations")
        return {"environment": environment, "schemaVersion": 1, **({"nativeProfile": info["nativeProfile"]} if profile_aware else {})}

    def register_meter(self, payload):
        def exact(value, fields):
            return isinstance(value, dict) and set(value) == set(fields.split(","))

        def label(value, maximum=300):
            return isinstance(value, str) and 0 < len(value) <= maximum and value.strip() == value

        def number(value):
            return type(value) in (int, float) and 0 <= value <= 1e12 and math.isfinite(value)

        if not exact(payload, "schemaVersion,catalog,binding") or type(payload.get("schemaVersion")) is not int or payload["schemaVersion"] != 1:
            raise BridgeError("INVALID_METER_REGISTRATION")
        catalog, binding = payload["catalog"], payload["binding"]
        if (not exact(catalog, "externalId,version,propertyExternalId,unitExternalId,name,resource,scope,serialNumber,initialValue,tariff,active")
                or not exact(binding, "externalId,accountExternalId,initialValue,active")):
            raise BridgeError("INVALID_METER_REGISTRATION")
        try:
            external = str(uuid.UUID(catalog["externalId"]))
        except (TypeError, ValueError, AttributeError):
            raise BridgeError("INVALID_METER_REGISTRATION") from None
        if (external != catalog["externalId"] or binding["externalId"] != external
                or type(catalog["version"]) is not int or catalog["version"] != 1
                or not label(catalog["propertyExternalId"])
                or not (catalog["unitExternalId"] is None or label(catalog["unitExternalId"]))
                or not label(catalog["name"])
                or not isinstance(catalog["serialNumber"], str) or len(catalog["serialNumber"]) > 300
                or catalog["serialNumber"].strip() != catalog["serialNumber"]
                or catalog["resource"] not in ["water", "electricity", "heating"]
                or catalog["scope"] not in ["individual", "common"]
                or (catalog["scope"] == "individual" and catalog["unitExternalId"] is None)
                or not number(catalog["initialValue"]) or not number(binding["initialValue"])
                or catalog["initialValue"] != binding["initialValue"]
                or round(binding["initialValue"], 10) != binding["initialValue"]
                or not number(catalog["tariff"])
                or type(catalog["active"]) is not bool or type(binding["active"]) is not bool
                or catalog["active"] != binding["active"]
                or not label(binding["accountExternalId"], 100)):
            raise BridgeError("INVALID_METER_REGISTRATION")
        source, environment = self.config.source_id, self.config.environment
        if getattr(self, "native_meter_registration", False):
            return parse_json(self.native.call("RegisterRentalMeter", source, environment,
                                              json.dumps(payload, ensure_ascii=False, allow_nan=False)))
        # Both exported operations in CFE 0.3 lock their source and are replay-safe.
        # Never send this bridge-owned kind through ApplyMessage's four-kind ABI.
        self.native.call("PutMeter", source, environment, json.dumps(binding, ensure_ascii=False, allow_nan=False))
        self.native.call("PutCatalog", source, environment, "meters", json.dumps(catalog, ensure_ascii=False, allow_nan=False))
        return {"accepted": True, "duplicate": False}

    def run_once(self):
        run_id = str(uuid.uuid4())
        self.trace_id = uuid.UUID(run_id).hex
        setter = getattr(self.transport, "set_trace", None)
        if setter is not None:
            setter(self.trace_id)
        try:
            result = self._run_once()
        except Exception as error:
            self.report(run_id, {"status":"failed","error":str(error) if isinstance(error,BridgeError) else "BRIDGE_FAILED","sent":0,"received":0,"rejected":0})
            raise
        self.report(run_id, {"status":"failed" if result["rejected"] else "ok","error":"EXCHANGE_REJECTED" if result["rejected"] else None,**result})
        return result

    def report(self, run_id, result):
        if getattr(self,"reporting",False):
            try:
                self.transport.call("/runs",{"runId":run_id,**{key:result[key] for key in ["status","error","sent","received","rejected"]}})
            except BridgeError:
                # Reporting failure cannot undo an already committed exchange.
                pass

    def _run_once(self):
        self.verify()
        source, environment = self.config.source_id, self.config.environment
        result = {"sent": 0, "received": 0, "duplicates": 0, "rejected": 0}
        if self.auto_export:
            self.native.call("QueueAll", source, environment)
        for _ in range(10):
            outgoing = parse_json(self.native.call("ClaimOutgoing", source, environment))
            if outgoing is None:
                break
            packet = outgoing.get("packet", {})
            if packet.get("environment") != environment or packet.get("messageId") != outgoing.get("messageId") or packet.get("kind") not in ["properties", "units", "tenants", "leases", "meters", "accounts", "statements"] or packet.get("schemaVersion") != 1:
                raise BridgeError("OUTGOING_PACKET_MISMATCH")
            answer = self.transport.call("/messages", packet)
            status = answer.get("status")
            if status not in {"applied", "failed"}:
                raise BridgeError("INVALID_CRM_RECEIPT")
            self.native.call("ConfirmOutgoing", source, environment, outgoing["messageId"], status == "applied")
            result["sent" if status == "applied" else "rejected"] += 1
            if status == "failed":
                break
        claimed = self.transport.call("/outbox/claim", {"limit": 50, "kinds": self.incoming_kinds})
        items = claimed.get("items")
        if not isinstance(items, list) or len(items) > 50:
            raise BridgeError("INVALID_CLAIM_RESPONSE")
        for message in items:
            if message.get("sourceId") != source or message.get("kind") not in self.incoming_kinds or not re.fullmatch(r"[A-Za-z0-9-]{1,100}", message.get("id", "")):
                raise BridgeError("INVALID_CLAIM_MESSAGE")
            envelope = {key: message[key] for key in ("messageId", "kind", "payload")}
            try:
                receipt = (self.register_meter(message["payload"]) if message["kind"] == "meter_registrations"
                           else parse_json(self.native.call("ApplyMessage", source, environment, json.dumps(envelope, ensure_ascii=False, allow_nan=False))))
            except BridgeError as error:
                registration_errors = {"METER_IDENTITY_IMMUTABLE", "INVALID_ACTIVE_FLAG", "STALE_VERSION", "VERSION_CONFLICT"} if message["kind"] == "meter_registrations" else set()
                if str(error) not in SEMANTIC_ERRORS | registration_errors:
                    raise
                self.transport.call("/outbox/" + message["id"] + "/ack", {"accepted": False, "error": str(error)})
                result["rejected"] += 1
                continue
            if receipt.get("accepted") is not True:
                raise BridgeError("INVALID_ONE_C_RECEIPT")
            acknowledgement = {"accepted": True}
            if self.native_profile == "rentestate30" and message["kind"] == "readings":
                payload = message["payload"]
                proof = parse_json(self.native.call("GetNativeReading", source, environment, payload["submissionId"]))
                if (not isinstance(proof, dict) or proof.get("posted") is not True
                        or any(proof.get(key) != payload.get(payload_key) for key, payload_key in [
                            ("submissionId", "submissionId"), ("meterId", "meterExternalId"), ("previous", "previous"), ("value", "value")])):
                    raise BridgeError("INVALID_NATIVE_READING_RESULT")
                acknowledgement["result"] = proof
            self.transport.call("/outbox/" + message["id"] + "/ack", acknowledgement)
            result["received"] += 1
            result["duplicates"] += receipt.get("duplicate") is True
        return result


def read_env(path):
    allowed = {"ONE_C_CRM_URL", "ONE_C_SOURCE_ID", "ONE_C_ENVIRONMENT", "ONE_C_SOURCE_TOKEN", "ONE_C_DATABASE", "ONE_C_USER", "ONE_C_PASSWORD", "ONE_C_SERVER", "ONE_C_INFOBASE", "ONE_C_ADAPTER_PROFILE", "ONE_C_CONNECTION_MODE"}
    try:
        lines = path.read_text(encoding="utf-8-sig").splitlines()
    except (OSError, UnicodeError) as error:
        raise BridgeError("ENV_FILE_UNAVAILABLE") from error
    result = {}
    for line in lines:
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        if "=" not in line:
            raise BridgeError("INVALID_ENV_FILE")
        name, value = line.split("=", 1)
        name, value = name.strip(), value.strip()
        if name not in allowed:
            raise BridgeError("INVALID_ENV_FILE")
        if name in result:
            raise BridgeError("INVALID_ENV_FILE")
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
            value = value[1:-1]
        result[name] = value
    return result


def load_env(path):
    for name, value in read_env(path).items():
        os.environ.setdefault(name, value)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--env-file", type=Path)
    parser.add_argument("--check", action="store_true", help="Validate source/environment and native adapter without delivering messages")
    parser.add_argument("--connection-mode", choices=["attach", "batch"], help="Attach never opens another 1C session; batch requires no interactive 1C client")
    args = parser.parse_args()
    def finish(payload, code):
        if args.env_file:
            status_file = args.env_file.with_suffix(".status.json")
            try:
                value = {"finishedAt":datetime.now(timezone.utc).isoformat(),**payload}
                temporary = status_file.with_name(status_file.name + "." + str(os.getpid()) + ".tmp")
                temporary.write_text(json.dumps(value)+"\n",encoding="utf-8")
                os.replace(temporary,status_file)
            except OSError:
                pass
        print(json.dumps(payload))
        return code
    worker = None
    try:
        if args.env_file:
            load_env(args.env_file)
        if args.connection_mode:
            os.environ["ONE_C_CONNECTION_MODE"] = args.connection_mode
        worker = Worker(Config.from_env())
        result = worker.verify() if args.check else worker.run_once()
        rejected=bool(result.get("rejected",0))
        trace = getattr(worker, "trace_id", None) or getattr(getattr(worker, "transport", None), "trace_id", None)
        return finish({"status":"failed" if rejected else "ok", **({"trace_id": trace} if trace else {}), **result},1 if rejected else 0)
    except BridgeError as error:
        return finish({"status":"failed","code":str(error), **({"trace_id": worker.trace_id} if getattr(worker, "trace_id", None) else {})},1)
    except Exception:
        return finish({"status":"failed","code":"BRIDGE_FAILED"},1)
    finally:
        native = getattr(worker, "native", None)
        if isinstance(native, Native):
            native.close()


if __name__ == "__main__":
    sys.exit(main())
