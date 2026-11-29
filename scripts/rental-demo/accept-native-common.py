"""Root-only, copied-base common reading acceptance; default is a no-COM plan.

The fixture must already contain ordinary posted native agreements. No fake LS,
native setup, capability enablement, HTTP, register edits or automatic retries.
"""
import argparse
import copy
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
from wirehouse_bridge import Config, Native, BridgeError, read_env, parse_json, native_connection_string
from native_connection import normalize_infobase_identity
s = importlib.util.spec_from_file_location("common_acceptance_base", Path(__file__).with_name("seed-native.py"))
base = importlib.util.module_from_spec(s); sys.modules[s.name] = base; s.loader.exec_module(base)


def build_plan(fixture, *, source_id, namespace, period, run_key, previous_milli=0, value_milli=10000):
    uuid.UUID(source_id); uuid.UUID(namespace)
    if not re.fullmatch(r"20\d{2}-(0[1-9]|1[0-2])", period) or not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", run_key):
        raise base.SeedError("INVALID_COMMON_ACCEPTANCE_PARAMETERS")
    if type(previous_milli) is not int or type(value_milli) is not int or not 0 <= previous_milli < value_milli <= 10**12:
        raise base.SeedError("INVALID_COMMON_ACCEPTANCE_VALUES")
    meter = fixture["meter"]
    if meter["scope"] != "common" or meter["unitExternalId"] is not None or meter["accountExternalId"] is not None or not meter["active"]:
        raise base.SeedError("PROPERTY_OWNED_COMMON_METER_WITHOUT_ACCOUNT_REQUIRED")
    allocations = fixture["expectedAllocations"]
    identities = {(a["contractId"], a["unitId"]) for a in allocations}
    if len(allocations) < 2 or len(allocations) > 500 or len(identities) != len(allocations):
        raise base.SeedError("DISTINCT_EXPLICIT_NATIVE_ALLOCATIONS_REQUIRED")
    for row in allocations:
        uuid.UUID(row["contractId"]); uuid.UUID(row["unitId"])
        coefficient = Decimal(str(row["coefficient"]))
        if not coefficient.is_finite() or not 0 < coefficient <= 1000000:
            raise base.SeedError("EXPLICIT_POSITIVE_NATIVE_COEFFICIENT_REQUIRED")
    identity = lambda key: str(uuid.uuid5(uuid.UUID(namespace), "native-common-acceptance/v1/" + source_id + "/" + run_key + "/" + key))
    message = {"messageId": identity("message"), "kind": "readings", "payload": {"schemaVersion": 1, "submissionId": identity("submission"), "period": period, "meterExternalId": meter["externalId"], "accountExternalId": None, "value": value_milli / 1000, "previous": previous_milli / 1000, "photoDocumentId": None}}
    return {"schemaVersion": 1, "sourceId": source_id, "namespace": namespace, "fixtureHash": base.digest(fixture), "meter": meter, "expectedAllocations": allocations, "message": message, "httpCalls": 0, "capabilityChanges": False, "productionWrites": False}


class CommonAdapter:
    def __init__(self, native, plan):
        self.native, self.app, self.plan = native, native.database, plan
        self.ids = base.NativeAdapter(self.app, {}, {})

    def call(self, method, payload):
        return parse_json(self.native.call(method, self.plan["sourceId"], "test", json.dumps(payload, ensure_ascii=False)))

    def query(self, text, **parameters):
        query = self.app.NewObject("Query"); query.Text = text
        for name, value in parameters.items(): query.SetParameter(name, value)
        return query.Execute().Select()

    def count(self, table, condition="", **parameters):
        rows = self.query("SELECT COUNT(*) AS Quantity FROM " + table + (" WHERE " + condition if condition else ""), **parameters)
        rows.Next(); return int(rows.Quantity)

    def verify_binding(self):
        rows = self.query("SELECT Payload FROM InformationRegister.WH_RentalProfiles WHERE SourceId = &Source", Source=self.plan["sourceId"])
        if not rows.Next(): raise base.SeedError("NATIVE_COMMON_SOURCE_PROFILE_REQUIRED")
        settings = parse_json(str(rows.Payload))
        found = [m for m in settings["meters"] if m["externalId"] == self.plan["meter"]["externalId"]]
        if found != [self.plan["meter"]]: raise base.SeedError("NATIVE_COMMON_FIXTURE_BINDING_MISMATCH")
        if not any(p["externalId"] == found[0]["propertyExternalId"] for p in settings["properties"]):
            raise base.SeedError("NATIVE_COMMON_PROPERTY_OUTSIDE_SOURCE")

    def snapshot(self):
        result = {key: self.count(table) for key, table in {"nativeMeters": "Catalog.АР_Счетчики", "nativeAddenda": "Document.АР_ДополнительноеСоглашение", "nativeReadingDocuments": "Document.АР_АктСнятияПоказанийСчетчика", "nativeChargeRows": "AccumulationRegister.АР_НачисленияПоТарифицируемымУслугам"}.items()}
        for key in ["WH_Meters", "WH_Inbox", "WH_Readings", "WH_NativeReadings", "WH_WorkEvents"]:
            result[key] = self.count("InformationRegister." + key, "SourceId = &Source", Source=self.plan["sourceId"])
        rows = self.query("SELECT Payload FROM InformationRegister.WH_RentalProfiles WHERE SourceId = &Source", Source=self.plan["sourceId"]); rows.Next()
        result["profileHash"] = base.digest(parse_json(str(rows.Payload)))
        meter = self.ids.ref("Catalog.АР_Счетчики", self.plan["meter"]["externalId"])
        rows = self.query("SELECT Ref AS Document, НомерСтроки AS Line, ПоказаниеНаНачалоПериода AS Previous, ПоказаниеНаКонецПериода AS Value FROM Document.АР_АктСнятияПоказанийСчетчика.Показания WHERE Счетчик <> &Meter ORDER BY Ref, НомерСтроки", Meter=meter)
        other = []
        while rows.Next(): other.append([self.ids.native_id(rows.Document), int(rows.Line), str(rows.Previous), str(rows.Value)])
        result["otherMeterHistoryHash"] = base.digest(other)
        return result

    def proof(self):
        return parse_json(self.native.call("GetNativeReading", self.plan["sourceId"], "test", self.plan["message"]["payload"]["submissionId"]))

    def verify(self, proof):
        p = self.plan; payload = p["message"]["payload"]
        if not proof or not proof.get("posted") or proof.get("meterId") != p["meter"]["externalId"] or proof["previous"] != payload["previous"] or proof["value"] != payload["value"]:
            raise base.SeedError("NATIVE_COMMON_READING_PROOF_MISMATCH")
        expected = {(a["contractId"], a["unitId"]): Decimal(str(a["coefficient"])) for a in p["expectedAllocations"]}
        actual = {(a["contractId"], a["unitId"]): a for a in proof["allocations"]}
        if set(actual) != set(expected) or len(actual) != len(proof["allocations"]) or proof["registerRows"] != len(expected):
            raise base.SeedError("NATIVE_COMMON_ALLOCATION_IDENTITIES_MISMATCH")
        delta = Decimal(str(payload["value"])) - Decimal(str(payload["previous"]))
        for key, coefficient in expected.items():
            row = actual[key]; amount = Decimal(str(row["amount"]))
            if Decimal(str(row["coefficient"])) != coefficient or Decimal(str(row["consumption"])) != delta * coefficient or not amount.is_finite() or amount < 0:
                raise base.SeedError("NATIVE_COMMON_ALLOCATION_VALUES_MISMATCH")
        doc = self.ids.ref("Document.АР_АктСнятияПоказанийСчетчика", proof["documentId"]).GetObject()
        if int(doc.СпособЗаполнения) != 0 or not doc.ДоговорКонтрагента.IsEmpty() or not doc.Контрагент.IsEmpty():
            raise base.SeedError("NATIVE_COMMON_DOCUMENT_MUST_NOT_HAVE_ANCHOR_CONTRACT")
        if self.count("InformationRegister.WH_Readings", 'SourceId = &Source AND SubmissionId = &Submission AND AccountExternalId = ""', Source=p["sourceId"], Submission=payload["submissionId"]) != 1:
            raise base.SeedError("NATIVE_COMMON_OBSERVATION_HAS_FAKE_ACCOUNT")
        return proof


def execute(adapter, journal, *, allow_absent_retry=False):
    plan = adapter.plan
    if journal.data.setdefault("planHash", base.digest(plan)) != base.digest(plan): raise base.SeedError("COMMON_ACCEPTANCE_PLAN_CONFLICT")
    if "baseline" not in journal.data:
        if adapter.proof() is not None: raise base.SeedError("UNOWNED_COMMON_NATIVE_FACT_EXISTS")
        journal.data["baseline"] = adapter.snapshot(); base.save_json(journal.filename, journal.data)
    before = journal.data["baseline"]
    def no_change(key, method, payload, error=None):
        if journal.data["entries"].get(key, {}).get("status") == "confirmed": return
        initial = adapter.snapshot()
        journal.update(key, status="explicit_replay_or_reject_intent")
        try: result = adapter.call(method, payload)
        except BridgeError as failure:
            if str(failure) != error: raise
            result = {"error": str(failure)}
        else:
            if error or not result.get("accepted") or not result.get("duplicate"): raise base.SeedError("EXPECTED_COMMON_REPLAY_OR_REJECTION_MISSING")
        if adapter.snapshot() != initial: raise base.SeedError("COMMON_REPLAY_OR_REJECTION_CHANGED_NATIVE_FACTS")
        journal.update(key, status="confirmed", receipt=result)
    no_change("capability-closed", "ApplyMessage", plan["message"], "NATIVE_COMMON_READING_NOT_CONFIGURED")
    wrong_account = copy.deepcopy(plan["message"]); wrong_account["payload"]["accountExternalId"] = "not-an-anchor-account"
    no_change("account-forbidden", "ApplyCommonReadingCandidate", wrong_account, "NATIVE_COMMON_ACCOUNT_FORBIDDEN")
    saved = journal.data["entries"].get("native-reading")
    if saved and adapter.proof() is None and allow_absent_retry:
        if saved.get("status") != "outcome_unknown" or adapter.snapshot() != before:
            raise base.SeedError("EXPLICIT_COMMON_RETRY_ABSENCE_NOT_PROVEN")
        history = list(saved.get("retryHistory", []))
        history.append({"previousStatus": saved["status"], "planHash": base.digest(plan), "nativeProofAbsent": True, "baselineSnapshotHash": base.digest(before), "actualSnapshotHash": base.digest(adapter.snapshot())})
        journal.update("native-reading", status="explicit_absence_verified_retry", retryHistory=history)
        saved = None
    if saved:
        proof = adapter.proof()
        if proof is None: raise base.SeedError("UNRESOLVED_COMMON_NATIVE_WRITE_OUTCOME")
        proof = adapter.verify(proof)
        if saved.get("proofHash") and saved["proofHash"] != base.digest(proof): raise base.SeedError("COMMON_NATIVE_PROOF_CHANGED")
    else:
        journal.update("native-reading", status="write_intent")
        try: receipt = adapter.call("ApplyCommonReadingCandidate", plan["message"])
        except Exception:
            journal.update("native-reading", status="outcome_unknown"); raise
        if not receipt.get("accepted"): raise base.SeedError("COMMON_NATIVE_RECEIPT_INVALID")
        proof = adapter.verify(adapter.proof())
    journal.update("native-reading", status="confirmed", proof=proof, proofHash=base.digest(proof))
    no_change("exact-replay", "ApplyCommonReadingCandidate", plan["message"])
    changed = copy.deepcopy(plan["message"]); changed["payload"]["value"] += 1
    no_change("changed-replay", "ApplyCommonReadingCandidate", changed, "MESSAGE_CONFLICT")
    after = adapter.snapshot()
    expected = {**before, "nativeReadingDocuments": before["nativeReadingDocuments"] + 1, "nativeChargeRows": before["nativeChargeRows"] + len(plan["expectedAllocations"]), "WH_Inbox": before["WH_Inbox"] + 1, "WH_Readings": before["WH_Readings"] + 1, "WH_NativeReadings": before["WH_NativeReadings"] + 1}
    if after != expected: raise base.SeedError("COMMON_NATIVE_PRESERVATION_MISMATCH")
    return {"passed": True, "proof": proof, "before": before, "after": after, "httpCalls": 0, "capabilityChanges": False, "productionWrites": False, "scope": "native-common-property-without-account-vendor-allocations-replay-only", "crossSourceNegativeClaimed": False, "photoWorkflowClaimed": False}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ["fixture", "env-file", "output"]: parser.add_argument("--" + name, required=True, type=Path)
    for name in ["namespace", "period", "run-key"]: parser.add_argument("--" + name, required=True)
    parser.add_argument("--previous-milli", type=int, default=0); parser.add_argument("--value-milli", type=int, default=10000)
    parser.add_argument("--copy-root", type=Path); parser.add_argument("--mode", choices=["attach", "batch"], default="attach"); parser.add_argument("--apply", action="store_true")
    parser.add_argument("--retry-absent-native", action="store_true", help="Explicit root-approved retry only after exact baseline/readback prove the previous unknown write absent")
    args = parser.parse_args(); values = read_env(args.env_file); values["ONE_C_CONNECTION_MODE"] = args.mode; config = Config.from_env(values)
    if config.environment != "test" or config.adapter_profile != "rentestate30": raise base.SeedError("ONLY_TEST_RENTAL_SOURCE_ALLOWED")
    plan = build_plan(json.loads(args.fixture.read_text("utf-8-sig")), source_id=config.source_id, namespace=args.namespace, period=args.period, run_key=args.run_key, previous_milli=args.previous_milli, value_milli=args.value_milli)
    path = args.output / "execution-plan.json"
    if path.exists() and base.digest(json.loads(path.read_text("utf8"))) != base.digest(plan): raise base.SeedError("IMMUTABLE_COMMON_PLAN_DIFFERS")
    base.save_json(path, plan)
    if not args.apply: print(json.dumps({"status": "planned", "nativeCalls": 0, "planHash": base.digest(plan)})); return
    identity = normalize_infobase_identity(native_connection_string(config)); expected = ntpath.normcase(ntpath.normpath(str(args.copy_root.resolve()))) if args.copy_root else ""
    if identity != ("file", expected) or ntpath.basename(expected) != "rental-copy" or ".local" not in Path(expected).parts: raise base.SeedError("ONLY_EXPLICIT_RENTAL_COPY_ALLOWED")
    native = Native(config)
    try:
        adapter = CommonAdapter(native, plan); adapter.verify_binding()
        journal = base.Journal(args.output / "checkpoint.json", plan["namespace"], identity)
        result = execute(adapter, journal, allow_absent_retry=args.retry_absent_native); base.save_json(args.output / "result.private.json", result)
        print(json.dumps({"status": "passed", "scope": result["scope"], "httpCalls": 0, "capabilityChanges": False}))
    except Exception as error:
        base.save_json(args.output / ("failure-" + str(uuid.uuid4()) + ".private.json"), {"code": base.native_diagnostic(error), **base.NativeAdapter(native.database, {}, {}).write_diagnostics(), "nativePassClaimed": False}); raise
    finally: native.close()


if __name__ == "__main__":
    try: main()
    except Exception as error:
        print(json.dumps({"status": "failed", "code": str(error) if isinstance(error, (base.SeedError, BridgeError)) else type(error).__name__, "nativePassClaimed": False})); raise SystemExit(1)
