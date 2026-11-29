"""Root-only acceptance of real rental meter/addendum/first-reading/replay.

Default is a no-COM plan. Apply is limited to the explicit disposable rental
COPY and test source. It never enables capabilities, sends HTTP, creates an OS
task, deletes native facts or retries an unresolved native write.
"""
import argparse
from decimal import Decimal
import importlib.util
import json
import ntpath
from pathlib import Path
import re
import sys
import uuid

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "integrations/one-c"))
from wirehouse_bridge import Config, Native, read_env, native_connection_string, parse_json, BridgeError
from native_connection import normalize_infobase_identity
spec = importlib.util.spec_from_file_location("meter_acceptance_base", Path(__file__).with_name("seed-native.py"))
base = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = base
spec.loader.exec_module(base)


def catalog_rows(value):
    if isinstance(value, list): return value
    if isinstance(value, dict) and isinstance(value.get("items"), list): return value["items"]
    if isinstance(value, dict) and isinstance(value.get("packets"), list):
        return next((p["items"] for p in value["packets"] if p.get("kind") == "meters"), [])
    raise base.SeedError("EXPORTED_NATIVE_METER_CATALOG_REQUIRED")


def build_plan(mapping, exported_catalog, *, namespace, source_id, run_key, as_of, value_milli=1234, photo_document_id=None):
    uuid.UUID(namespace); uuid.UUID(source_id)
    base.dt.date.fromisoformat(as_of)
    if not re.fullmatch(r"[a-zA-Z0-9_-]{1,64}", run_key) or type(value_milli) is not int or not 0 < value_milli <= 1000000000:
        raise base.SeedError("INVALID_METER_ACCEPTANCE_PARAMETERS")
    existing = next((m for m in mapping["profile"]["meters"] if m["scope"] == "individual" and m["resource"] == "water" and m["active"]), None)
    if not existing: raise base.SeedError("CONFIGURED_NATIVE_INDIVIDUAL_WATER_METER_REQUIRED")
    catalog = next((m for m in catalog_rows(exported_catalog) if m["externalId"] == existing["externalId"]), None)
    if not catalog: raise base.SeedError("EXPORTED_NATIVE_METER_CATALOG_REQUIRED")
    lease = next((a for a in mapping["accounts"] if a["externalId"] == existing["accountExternalId"] and a["status"] == "active"), None)
    if not lease: raise base.SeedError("ACTIVE_NATIVE_ACCOUNT_REQUIRED")
    identity = lambda key: str(uuid.uuid5(uuid.UUID(namespace), "native-meter-acceptance/v1/" + source_id + "/" + run_key + "/" + key))
    meter_id = identity("meter")
    registration = {"schemaVersion": 1, "catalog": {"externalId": meter_id, "version": 1, "propertyExternalId": existing["propertyExternalId"], "unitExternalId": existing["unitExternalId"], "name": "Водомер холодной воды — дополнительный ввод", "resource": "water", "scope": "individual", "serialNumber": "ВК-26-" + meter_id[:8].upper(), "initialValue": 0, "tariff": catalog["tariff"], "active": True}, "binding": {"externalId": meter_id, "accountExternalId": existing["accountExternalId"], "initialValue": 0, "active": True}}
    def reading(period, suffix):
        return {"messageId": identity("message/" + suffix), "kind": "readings", "payload": {"schemaVersion": 1, "submissionId": identity("submission/" + suffix), "period": period, "meterExternalId": meter_id, "accountExternalId": existing["accountExternalId"], "value": value_milli / 1000, "previous": 0, "photoDocumentId": photo_document_id}}
    first = base.dt.date.fromisoformat(as_of).replace(day=1)
    previous_period = (first - base.dt.timedelta(days=1)).isoformat()[:7]
    return {"schemaVersion": 1, "namespace": namespace, "sourceId": source_id, "environment": "test", "asOf": as_of,
            "mappingHash": base.digest(mapping), "originalMeterId": existing["externalId"], "originalAccountId": existing["accountExternalId"], "nativeServiceId": existing["serviceId"],
            "registration": registration, "priorMonthRejected": reading(previous_period, "prior-month"), "firstReading": reading(as_of[:7], "current-month"),
            "steps": ["register-native-meter-and-addendum", "lost-registration-ack-replay", "reject-changed-registration", "reject-prior-month-before-first-reading", "first-current-month-native-reading", "lost-reading-ack-replay"],
            "httpCalls": 0, "productionWrites": False, "capabilityChanges": False, "photoWorkflowClaimed": False}


class Acceptance:
    def __init__(self, native, plan):
        self.native, self.app, self.plan = native, native.database, plan
        self.identities = base.NativeAdapter(self.app, {}, {})

    def call(self, method, *args): return parse_json(self.native.call(method, *args))

    def query(self, text, **values):
        query = self.app.NewObject("Query"); query.Text = text
        for key, value in values.items(): query.SetParameter(key, value)
        return query.Execute().Select()

    def count(self, table, where="", **values):
        rows = self.query("SELECT COUNT(*) AS Quantity FROM " + table + (" WHERE " + where if where else ""), **values)
        rows.Next(); return int(rows.Quantity)

    def snapshot(self):
        p = self.plan
        result = {name: self.count(table) for name, table in {"nativeMeters": "Catalog.АР_Счетчики", "nativeAddenda": "Document.АР_ДополнительноеСоглашение", "nativeReadingDocuments": "Document.АР_АктСнятияПоказанийСчетчика"}.items()}
        for name in ["WH_Meters", "WH_Inbox", "WH_Readings", "WH_NativeReadings", "WH_WorkEvents"]:
            result[name] = self.count("InformationRegister." + name, "SourceId = &SourceId", SourceId=p["sourceId"])
        old = self.identities.ref("Catalog.АР_Счетчики", p["originalMeterId"])
        rows = self.query("SELECT Ref AS Document, НомерСтроки AS RowNumber, ПоказаниеНаНачалоПериода AS Previous, ПоказаниеНаКонецПериода AS Value FROM Document.АР_АктСнятияПоказанийСчетчика.Показания WHERE Счетчик = &Meter ORDER BY Ref, НомерСтроки", Meter=old)
        history = []
        while rows.Next(): history.append({"documentId": self.identities.native_id(rows.Document), "line": int(rows.RowNumber), "previous": str(rows.Previous), "value": str(rows.Value)})
        obj = old.GetObject()
        result["oldMeter"] = {"id": p["originalMeterId"], "deleted": bool(obj.DeletionMark), "name": str(obj.Description), "serial": str(obj.НомерСчетчика), "historyHash": base.digest(history), "historyRows": len(history)}
        return result

    def registration(self):
        p = self.plan
        return self.call("GetNativeMeterRegistration", p["sourceId"], "test", p["registration"]["catalog"]["externalId"])

    def stable_metadata(self):
        """Existing profile/stream/snapshot facts; exclude only our new binding."""
        source = self.plan["sourceId"]
        rows = self.query("SELECT Payload FROM InformationRegister.WH_RentalProfiles WHERE SourceId = &Source", Source=source)
        if not rows.Next(): raise base.SeedError("NATIVE_SOURCE_PROFILE_REQUIRED")
        profile = parse_json(str(rows.Payload))
        new_id = self.plan["registration"]["catalog"]["externalId"]
        profile["meters"] = [m for m in profile["meters"] if m["externalId"] != new_id]
        values = {"existingProfileHash": base.digest(profile)}
        for table, fields in [("WH_Streams", ["Kind", "PayloadHash", "MessageId"]), ("WH_Snapshots", ["Kind", "ExternalId", "PayloadHash", "Version"])]:
            rows = self.query("SELECT " + ", ".join(fields) + " FROM InformationRegister." + table + " WHERE SourceId = &Source ORDER BY " + ", ".join(fields[:2]), Source=source)
            actual = []
            while rows.Next(): actual.append([str(getattr(rows, name)) for name in fields])
            values[table + "Hash"] = base.digest(actual)
        return values

    def reading(self):
        p = self.plan
        return self.call("GetNativeReading", p["sourceId"], "test", p["firstReading"]["payload"]["submissionId"])

    def verify_registration(self, proof):
        p = self.plan
        if not proof or proof.get("meterId") != p["registration"]["catalog"]["externalId"] or not proof.get("posted") or proof.get("effectiveDate") != p["asOf"] or proof.get("request") != p["registration"]:
            raise base.SeedError("NATIVE_REGISTRATION_READBACK_MISMATCH")
        doc = self.identities.ref("Document.АР_ДополнительноеСоглашение", proof["documentId"]).GetObject()
        if not doc.Posted or self.count("InformationRegister.АР_СтатусыОбъектовАренды", "Регистратор = &Recorder AND Активность", Recorder=doc.Ref) == 0:
            raise base.SeedError("NATIVE_ADDENDUM_MOVEMENTS_MISSING")
        meter = self.identities.ref("Catalog.АР_Счетчики", proof["meterId"]).GetObject()
        if meter is None or meter.DeletionMark or meter.Description != p["registration"]["catalog"]["name"] or meter.НомерСчетчика != p["registration"]["catalog"]["serialNumber"]:
            raise base.SeedError("NATIVE_NEW_METER_FIELDS_MISMATCH")
        table = doc.ПеременнаяЧастьАренднойПлаты
        selected = []
        for index in range(table.Count()):
            row = table.Get(index)
            if self.identities.native_id(row.ОбъектАренды) == p["registration"]["catalog"]["unitExternalId"] and self.identities.native_id(row.Услуга) == p["nativeServiceId"]:
                selected.append(row.Счетчик)
        if len(selected) != 1: raise base.SeedError("NATIVE_ADDENDUM_SERVICE_LINE_AMBIGUOUS")
        new = self.identities.ref("Catalog.АР_Счетчики", proof["meterId"])
        old = self.identities.ref("Catalog.АР_Счетчики", p["originalMeterId"])
        for member in [new, old]:
            if self.count("Catalog.АР_СпискиСчетчиков.СписокСчетчиков", "Ref = &List AND Счетчик = &Meter", List=selected[0], Meter=member) != 1:
                raise base.SeedError("NATIVE_REAL_COUNTER_LIST_MEMBERSHIP_MISMATCH")
        proof["nativeCounterListId"] = self.identities.native_id(selected[0])
        return proof

    def verify_reading(self, proof):
        payload = self.plan["firstReading"]["payload"]
        if not proof or not proof.get("posted") or proof.get("meterId") != payload["meterExternalId"] or proof.get("registerRows", 0) < 1 or Decimal(str(proof["value"])) != Decimal(str(payload["value"])) or proof["previous"] != 0:
            raise base.SeedError("NATIVE_FIRST_READING_READBACK_MISMATCH")
        return proof


def execute(adapter, journal, *, allow_absent_registration_retry=False):
    p = adapter.plan
    fingerprint = base.digest(p)
    previous = journal.data.setdefault("planHash", fingerprint)
    if previous != fingerprint: raise base.SeedError("METER_ACCEPTANCE_PLAN_CONFLICT")
    before = journal.data.get("baseline")
    if before is None:
        if adapter.registration() is not None or adapter.reading() is not None: raise base.SeedError("UNOWNED_ACCEPTANCE_NATIVE_FACT_EXISTS")
        before = adapter.snapshot(); journal.data["baseline"] = before; base.save_json(journal.filename, journal.data)
        if hasattr(adapter, "stable_metadata"):
            journal.data["stableMetadataBefore"] = adapter.stable_metadata()
            journal.data["stableMetadataOriginalCaptured"] = True
            base.save_json(journal.filename, journal.data)

    def positive(key, method, payload, getter, verify):
        entry = journal.data["entries"].get(key)
        if key == "registration" and entry and getter() is None and allow_absent_registration_retry:
            if entry.get("status") != "outcome_unknown" or entry.get("definitionHash") != base.digest(payload) or adapter.snapshot() != before:
                raise base.SeedError("EXPLICIT_REGISTRATION_RETRY_ABSENCE_NOT_PROVEN")
            metadata = adapter.stable_metadata() if hasattr(adapter, "stable_metadata") else None
            previous_metadata = journal.data.get("stableMetadataBefore")
            if previous_metadata is not None and previous_metadata != metadata:
                raise base.SeedError("EXPLICIT_REGISTRATION_RETRY_METADATA_CHANGED")
            if metadata is not None and previous_metadata is None:
                # The first legacy attempt did not capture these hashes. Keep
                # that limitation explicit rather than inventing old evidence.
                journal.data["stableMetadataBefore"] = metadata
                journal.data["stableMetadataOriginalCaptured"] = False
            history = list(entry.get("retryHistory", []))
            history.append({"previousStatus": entry["status"], "definitionHash": base.digest(payload), "nativeProofAbsent": True, "originalSnapshotHash": base.digest(before), "actualSnapshotHash": base.digest(adapter.snapshot()), "stableMetadataAtRetry": metadata, "stableMetadataOriginalCaptured": journal.data.get("stableMetadataOriginalCaptured", False)})
            journal.update(key, status="explicit_absence_verified_retry", retryHistory=history)
            entry = None
        if entry:
            proof = getter()
            if proof is None: raise base.SeedError("UNRESOLVED_ACCEPTANCE_NATIVE_OUTCOME:" + key)
            verify(proof)
            if entry.get("proof") and base.digest(entry["proof"]) != base.digest(proof): raise base.SeedError("ACCEPTANCE_NATIVE_FACT_CHANGED")
        else:
            journal.update(key, status="native_write_intent", definitionHash=base.digest(payload))
            try:
                receipt = adapter.call(method, p["sourceId"], "test", json.dumps(payload, ensure_ascii=False))
            except Exception as error:
                failures = list(journal.data["entries"][key].get("attemptFailures", []))
                diagnostics = adapter.identities.write_diagnostics() if hasattr(adapter, "identities") else {}
                failures.append({"code": base.native_diagnostic(error), **diagnostics})
                journal.update(key, status="outcome_unknown", attemptFailures=failures)
                raise
            if not receipt or receipt.get("accepted") is not True: raise base.SeedError("NATIVE_ACCEPTANCE_RECEIPT_INVALID")
            proof = verify(getter())
        journal.update(key, status="confirmed", proof=proof, definitionHash=base.digest(payload))
        return proof

    registration = positive("registration", "RegisterRentalMeter", p["registration"], adapter.registration, adapter.verify_registration)
    expected_registered = {**before, "nativeMeters": before["nativeMeters"] + 1, "nativeAddenda": before["nativeAddenda"] + 1,
                           "WH_Meters": before["WH_Meters"] + 1, "WH_Inbox": before["WH_Inbox"] + 1, "WH_WorkEvents": before["WH_WorkEvents"] + 1}
    if not journal.data["entries"].get("first-reading") and adapter.snapshot() != expected_registered:
        raise base.SeedError("NATIVE_REGISTRATION_PRESERVATION_MISMATCH")

    def unchanged(key, method, payload, expected_error=None):
        if journal.data["entries"].get(key, {}).get("status") == "confirmed": return
        snapshot = adapter.snapshot()
        journal.update(key, status="explicit_replay_or_rejection_intent", definitionHash=base.digest(payload))
        try:
            result = adapter.call(method, p["sourceId"], "test", json.dumps(payload, ensure_ascii=False))
        except BridgeError as error:
            if str(error) != expected_error: raise
            result = {"rejected": True, "error": str(error)}
        else:
            if expected_error or not result or result.get("accepted") is not True or result.get("duplicate") is not True:
                raise base.SeedError("EXPECTED_NATIVE_REPLAY_OR_REJECTION_NOT_OBSERVED")
        if adapter.snapshot() != snapshot: raise base.SeedError("REPLAY_OR_REJECTION_CHANGED_NATIVE_FACTS")
        journal.update(key, status="confirmed", receipt=result, snapshotHash=base.digest(snapshot))

    unchanged("registration-replay", "RegisterRentalMeter", p["registration"])
    conflict = json.loads(json.dumps(p["registration"])); conflict["catalog"]["name"] += " изменён"
    unchanged("registration-conflict", "RegisterRentalMeter", conflict, "MESSAGE_CONFLICT")
    unchanged("prior-month", "ApplyMessage", p["priorMonthRejected"], "NATIVE_METER_NOT_COMMISSIONED")
    reading = positive("first-reading", "ApplyMessage", p["firstReading"], adapter.reading, adapter.verify_reading)
    unchanged("reading-replay", "ApplyMessage", p["firstReading"])
    after = adapter.snapshot()
    if journal.data.get("stableMetadataBefore") is not None and adapter.stable_metadata() != journal.data["stableMetadataBefore"]:
        raise base.SeedError("NATIVE_EXISTING_PROFILE_STREAM_SNAPSHOT_CHANGED")
    expected = {**expected_registered, "nativeReadingDocuments": before["nativeReadingDocuments"] + 1,
                "WH_Inbox": before["WH_Inbox"] + 2, "WH_Readings": before["WH_Readings"] + 1, "WH_NativeReadings": before["WH_NativeReadings"] + 1}
    if after != expected: raise base.SeedError("NATIVE_FIRST_READING_PRESERVATION_MISMATCH")
    return {"passed": True, "sourceId": p["sourceId"], "registration": registration, "reading": reading,
            "before": before, "after": after, "httpCalls": 0, "productionWrites": False, "capabilityChanges": False,
            "scope": "native-copy-registration-first-reading-replay-only", "photoWorkflowClaimed": False}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mapping", type=Path, required=True)
    parser.add_argument("--meter-catalog", type=Path, required=True)
    parser.add_argument("--env-file", type=Path, required=True)
    parser.add_argument("--namespace", required=True)
    parser.add_argument("--run-key", required=True)
    parser.add_argument("--as-of", required=True)
    parser.add_argument("--photo-document-id")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--copy-root", type=Path)
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--mode", choices=["attach", "batch"], default="attach")
    parser.add_argument("--retry-absent-registration", action="store_true", help="Explicit root-approved retry only after native proof absence and exact saved baseline")
    args = parser.parse_args()
    values = read_env(args.env_file); values["ONE_C_CONNECTION_MODE"] = args.mode
    config = Config.from_env(values)
    if config.environment != "test" or config.adapter_profile != "rentestate30": raise base.SeedError("ONLY_EXPLICIT_TEST_RENTAL_SOURCE_ALLOWED")
    plan = build_plan(json.loads(args.mapping.read_text("utf-8-sig")), json.loads(args.meter_catalog.read_text("utf-8-sig")), namespace=args.namespace, source_id=config.source_id, run_key=args.run_key, as_of=args.as_of, photo_document_id=args.photo_document_id)
    args.output.mkdir(parents=True, exist_ok=True)
    path = args.output / "execution-plan.json"
    if path.exists() and base.digest(json.loads(path.read_text("utf-8"))) != base.digest(plan): raise base.SeedError("IMMUTABLE_METER_ACCEPTANCE_PLAN_DIFFERS")
    base.save_json(path, plan)
    if not args.apply:
        print(json.dumps({"status": "planned", "nativeCalls": 0, "planHash": base.digest(plan), "capabilityChanges": False})); return
    identity = normalize_infobase_identity(native_connection_string(config))
    expected = ntpath.normcase(ntpath.normpath(str(args.copy_root.resolve()))) if args.copy_root else ""
    if identity != ("file", expected) or ntpath.basename(expected) != "rental-copy" or ".local" not in Path(expected).parts:
        raise base.SeedError("ONLY_EXPLICIT_RENTAL_COPY_ALLOWED")
    journal = base.Journal(args.output / "checkpoint.json", plan["namespace"], identity)
    native = Native(config)
    try:
        info = parse_json(native.call("SourceAdapterInfo", plan["sourceId"], "test"))
        if info.get("nativeProfile") != "rentestate30" or not info.get("nativeProfileReady"): raise base.SeedError("EXACT_RENTAL_PROFILE_REQUIRED")
        result = execute(Acceptance(native, plan), journal, allow_absent_registration_retry=args.retry_absent_registration)
        base.save_json(args.output / "result.private.json", result)
        print(json.dumps({"status": "passed", "scope": result["scope"], "httpCalls": 0, "capabilityChanges": False}))
    except Exception as error:
        details = base.NativeAdapter(native.database, {}, {}).write_diagnostics()
        base.save_json(args.output / ("failure-" + str(uuid.uuid4()) + ".private.json"), {"code": base.native_diagnostic(error), **details, "nativeRuntimePassClaimed": False})
        raise
    finally:
        native.close()


if __name__ == "__main__":
    try: main()
    except Exception as error:
        print(json.dumps({"status": "failed", "code": str(error) if isinstance(error, (base.SeedError, BridgeError)) else type(error).__name__, "nativeRuntimePassClaimed": False}))
        raise SystemExit(1)
