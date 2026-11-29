"""Root-only native vendor print probe; import and reuse an existing handle.

No connector, process launch, application Quit, HTTP, document writes or template
substitution. A failure remains a failure; no placeholder PDF is generated.
"""
import hashlib
import json
from pathlib import Path
import re
import uuid

KINDS = {
    "rental_accrual_act": ("АР_НачислениеАренднойПлаты", "Акт"),
    "meter_reading_act": ("АР_АктСнятияПоказанийСчетчика", "Акт"),
    "rental_handover_act": ("АР_ЗаключениеДоговораАренды", "ПередаточныйАкт"),
}
MAX_PDF_BYTES = 12_000_000  # Base64 <= 16 MB; ingress max string is 17 MB.


class PrintProbeError(RuntimeError): pass


def native_guid(app, reference):
    return str(uuid.UUID(str(app.String(reference.UUID()))))


def inspect_pdf(content):
    if not isinstance(content, bytes) or len(content) < 256 or len(content) > MAX_PDF_BYTES or not content.startswith(b"%PDF-") or b"%%EOF" not in content[-1024:]:
        raise PrintProbeError("NATIVE_VENDOR_PDF_REQUIRED")
    return {"sha256": hashlib.sha256(content).hexdigest(), "sizeBytes": len(content), "mimeType": "application/pdf"}


def isolatedNativePrintProbe(app, targets, output_root):
    """Print exact supplied native GUIDs through the published vendor manager API.

    targets=[{kind, documentId, organizationId}]. This is a print probe only;
    source-scoped link/ACL validation is performed by NativeDocuments.bsl before
    a resulting artifact is eligible for the source-document ingress.
    """
    if (str(app.Metadata.Name), str(app.Metadata.Vendor), str(app.Metadata.Version)) != ("АрендаИУправлениеНедвижимостью", 'Фирма "ЭЛИАС"', "3.0.211.21/3.3.3.354"):
        raise PrintProbeError("EXACT_RENTAL_CONFIGURATION_REQUIRED")
    if not isinstance(targets, list) or not 1 <= len(targets) <= 3:
        raise PrintProbeError("EXPLICIT_NATIVE_PRINT_TARGETS_REQUIRED")
    output = Path(output_root).resolve()
    output.mkdir(parents=True, exist_ok=True)
    results = []
    seen = set()
    for target in targets:
        if set(target) != {"kind", "documentId", "organizationId"} or target["kind"] not in KINDS:
            raise PrintProbeError("UNSUPPORTED_NATIVE_PRINT_TARGET")
        kind = target["kind"]; document_id = str(uuid.UUID(target["documentId"])); organization_id = str(uuid.UUID(target["organizationId"]))
        if (kind, document_id) in seen: raise PrintProbeError("DUPLICATE_NATIVE_PRINT_TARGET")
        seen.add((kind, document_id))
        metadata, layout = KINDS[kind]
        manager = getattr(app.Documents, metadata)
        reference = manager.GetRef(app.NewObject("UUID", document_id))
        document = reference.GetObject()
        if document is None or document.DeletionMark or not document.Posted:
            raise PrintProbeError("POSTED_NATIVE_PRINT_DOCUMENT_REQUIRED")
        if native_guid(app, document.Организация) != organization_id:
            raise PrintProbeError("NATIVE_PRINT_ORGANIZATION_MISMATCH")
        collection = app.УправлениеПечатью.ПодготовитьКоллекциюПечатныхФорм(layout)
        output_parameters = app.УправлениеПечатью.ПодготовитьСтруктуруПараметровВывода()
        references = app.NewObject("Array"); references.Add(reference)
        parameters = app.NewObject("Structure"); objects = app.NewObject("ValueList")
        manager.Печать(references, parameters, collection, objects, output_parameters)
        if collection.Count() != 1: raise PrintProbeError("ONE_NATIVE_PRINT_FORM_REQUIRED")
        form = collection.Get(0)
        if str(form.ИмяМакета) != layout:
            raise PrintProbeError("NATIVE_PRINT_LAYOUT_MISMATCH")
        spreadsheet = form.ТабличныйДокумент
        filename = output / (kind + "-" + document_id + ".pdf")
        if filename.exists(): raise PrintProbeError("PRINT_PROBE_OUTPUT_ALREADY_EXISTS")
        spreadsheet.Write(str(filename), app.SpreadsheetDocumentFileType.PDF)
        content = filename.read_bytes()
        result = {"kind": kind, "documentId": document_id, "organizationId": organization_id, "metadata": metadata, "layout": layout, "issuedOn": f"{document.Date.year:04d}-{document.Date.month:02d}-{document.Date.day:02d}", "file": str(filename), **inspect_pdf(content), "nativeManagerPrinted": True, "httpCalls": 0, "documentWrites": 0}
        results.append(result)
        # No contents, contacts or credentials in the manifest; actual PDFs are
        # private fixtures until the native owner reviews them for publication.
        (output / "print-proof.private.json").write_text(json.dumps({"configurationVersion": str(app.Metadata.Version), "items": results, "allTargetsPrinted": len(results) == len(targets), "placeholderFiles": 0}, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return results
