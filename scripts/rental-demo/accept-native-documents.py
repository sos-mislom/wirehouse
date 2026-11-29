"""Reuse the root's existing native handle for real PDF/source-ingress acceptance.

No connector/process launch or automatic uncertain-write retries. The explicitly
bounded lost-ACK replay occurs only after a definitive successful HTTP receipt.
ACL/UI downloads remain a separate server-role acceptance step.
"""
import base64
import hashlib
import importlib.util
import json
from pathlib import Path
import uuid

SPEC = importlib.util.spec_from_file_location("native_document_print_probe", Path(__file__).with_name("probe-native-print.py"))
probe = importlib.util.module_from_spec(SPEC); SPEC.loader.exec_module(probe)


class NativeDocumentError(RuntimeError): pass


def digest(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def verified_body(body):
    if not isinstance(body, dict) or body.get("mimeType") != "application/pdf" or type(body.get("version")) is not int or body["version"] < 1:
        raise NativeDocumentError("NATIVE_PRINT_BODY_INVALID")
    try: binary = base64.b64decode(body["contentBase64"], validate=True)
    except (ValueError, KeyError): raise NativeDocumentError("NATIVE_PRINT_PDF_INVALID") from None
    return binary, probe.inspect_pdf(binary)


def verified_receipt(response, body, fingerprint, source_id):
    item = response.get("item") if isinstance(response, dict) else None
    if not isinstance(item, dict) or type(response.get("duplicate")) is not bool or item.get("source") != "one_c" or item.get("sourceId") != source_id or item.get("sourceExternalId") != body["externalId"] or item.get("sourceVersion") != body["version"] or item.get("sha256") != fingerprint["sha256"] or item.get("sizeBytes") != fingerprint["sizeBytes"] or item.get("mimeType") != "application/pdf":
        raise NativeDocumentError("NATIVE_PRINT_HTTP_RECEIPT_MISMATCH")
    try: uuid.UUID(item["id"])
    except (KeyError, ValueError, TypeError): raise NativeDocumentError("NATIVE_PRINT_HTTP_RECEIPT_MISMATCH") from None
    return {"externalId": body["externalId"], "version": body["version"], "sha256": fingerprint["sha256"], "documentId": item["id"]}


def isolatedNativeDocumentAcceptance(app, source_id, environment, targets, output_root, transport):
    """Root calls once with its current app and test-only configured Transport.

    targets=[{kind:'rental_accrual_act'|'meter_reading_act',documentId:UUID}].
    The fixed /documents suffix is appended by the reviewed source Transport;
    no URL, source bearer, request body or native business data is logged here.
    """
    source_id = str(uuid.UUID(source_id))
    if environment != "test" or transport.config.environment != "test" or transport.config.source_id != source_id:
        raise NativeDocumentError("ONLY_EXACT_TEST_SOURCE_ALLOWED")
    if (str(app.Metadata.Name), str(app.Metadata.Vendor), str(app.Metadata.Version)) != ("АрендаИУправлениеНедвижимостью", 'Фирма "ЭЛИАС"', "3.0.211.21/3.3.3.354"):
        raise NativeDocumentError("EXACT_RENTAL_CONFIGURATION_REQUIRED")
    if not isinstance(targets, list) or not 1 <= len(targets) <= 2 or len({(row["kind"], row["documentId"]) for row in targets}) != len(targets):
        raise NativeDocumentError("EXPLICIT_NATIVE_PRINT_TARGETS_REQUIRED")
    output = Path(output_root).resolve(); output.mkdir(parents=True, exist_ok=True)
    journal = output / "source-print-acceptance.private.json"
    if journal.exists(): raise NativeDocumentError("ACCEPTANCE_OUTPUT_ALREADY_EXISTS")
    module = app.WH_Exchange
    proof = {"schemaVersion": 1, "sourceId": source_id, "items": [], "passed": False, "httpAttempts": 0, "nativeBusinessWrites": 0, "productionWrites": False, "aclRoleUiPassed": False}
    def save(): journal.write_text(json.dumps(proof, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    save()
    for target in targets:
        if set(target) != {"kind", "documentId"} or target["kind"] not in {"rental_accrual_act", "meter_reading_act"}:
            raise NativeDocumentError("UNSUPPORTED_NATIVE_PRINT_TARGET")
        document_id = str(uuid.UUID(target["documentId"]))
        body = json.loads(module.PrepareNativePrint(source_id, environment, target["kind"], document_id))
        content, fingerprint = verified_body(body)
        if body["externalId"] != target["kind"] + ":" + document_id:
            raise NativeDocumentError("NATIVE_PRINT_TARGET_ID_MISMATCH")
        filename = output / (target["kind"] + "-" + document_id + ".pdf")
        if filename.exists(): raise NativeDocumentError("NATIVE_PRINT_OUTPUT_ALREADY_EXISTS")
        filename.write_bytes(content)
        entry = {"kind": target["kind"], "nativeId": document_id, "externalId": body["externalId"], "version": body["version"], "bodyHash": digest(body), **fingerprint, "state": "http_intent", "file": str(filename)}
        proof["items"].append(entry); save()
        pending = json.loads(module.ClaimNativePrint(source_id, environment))
        if pending is None or pending.get("body") != body or pending.get("sha256") != fingerprint["sha256"] or pending.get("sizeBytes") != fingerprint["sizeBytes"]:
            raise NativeDocumentError("NATIVE_PRINT_PENDING_CACHE_MISMATCH")
        # A thrown/ambiguous transport failure leaves this durable intent and
        # native pending cache intact; it never advances to another attempt.
        proof["httpAttempts"] += 1; save()
        first = transport.call("/documents", body)
        receipt = verified_receipt(first, body, fingerprint, source_id)
        entry.update({"state": "received_before_native_ack", "documentId": receipt["documentId"], "firstDuplicate": first["duplicate"]}); save()
        pending = json.loads(module.ClaimNativePrint(source_id, environment))
        if pending is None or digest(pending.get("body")) != entry["bodyHash"] or pending.get("sha256") != fingerprint["sha256"]:
            raise NativeDocumentError("NATIVE_PRINT_RETRY_CACHE_CHANGED")
        proof["httpAttempts"] += 1; save()
        replay = transport.call("/documents", pending["body"])
        second_receipt = verified_receipt(replay, body, fingerprint, source_id)
        if second_receipt != receipt or not replay["duplicate"]:
            raise NativeDocumentError("NATIVE_PRINT_LOST_ACK_REPLAY_DUPLICATED")
        module.ConfirmNativePrint(source_id, environment, json.dumps(receipt, ensure_ascii=False))
        entry["state"] = "native_ack_confirmed"; save()
        same = json.loads(module.PrepareNativePrint(source_id, environment, target["kind"], document_id))
        if same != body or json.loads(module.ClaimNativePrint(source_id, environment)) is not None:
            raise NativeDocumentError("NATIVE_PRINT_ACK_OR_STABLE_VERSION_MISMATCH")
        entry["stableCacheReplay"] = True; save()
    proof["passed"] = True
    proof["scope"] = "real-vendor-PDF-source-ingress-exact-body-version-lost-ACK-replay"
    save(); return proof
