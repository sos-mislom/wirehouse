"""No connection or Write: inspect unpublished document reference semantics.

The root native owner calls probe(app, plan) on its existing copied-base handle.
Uses typed vendor Fill with a dated contract; no list/graph cleaner or posting.
"""
import importlib.util
from pathlib import Path
import sys
import uuid

s = importlib.util.spec_from_file_location("registration_probe_base", Path(__file__).with_name("seed-native.py"))
base = importlib.util.module_from_spec(s); sys.modules[s.name] = base; s.loader.exec_module(base)


def probe(app, plan):
    if str(app.Metadata.Name) != "АрендаИУправлениеНедвижимостью" or str(app.Metadata.Version) != "3.0.211.21/3.3.3.354": raise base.SeedError("EXACT_RENTAL_CONFIGURATION_REQUIRED")
    ids = base.NativeAdapter(app, {}, {})
    query = app.NewObject("Query")
    query.Text = "SELECT Payload FROM InformationRegister.WH_RentalProfiles WHERE SourceId = &Source"
    query.SetParameter("Source", plan["sourceId"]); rows = query.Execute().Select()
    if not rows.Next(): raise base.SeedError("NATIVE_PROFILE_REQUIRED")
    profile = base.json.loads(str(rows.Payload))
    query.Text = "SELECT LeaseExternalId FROM InformationRegister.WH_Accounts WHERE SourceId = &Source AND ExternalId = &Account"
    query.SetParameter("Account", plan["originalAccountId"]); rows = query.Execute().Select()
    if not rows.Next(): raise base.SeedError("NATIVE_ACCOUNT_REQUIRED")
    lease = next(x for x in profile["leases"] if x["externalId"] == str(rows.LeaseExternalId))
    basis = ids.ref("Document.АР_ЗаключениеДоговораАренды", lease["rentalDocumentId"]).GetObject()
    if not basis.Posted: raise base.SeedError("POSTED_NATIVE_BASIS_REQUIRED")
    manager = app.Documents.АР_ДополнительноеСоглашение
    agreement = manager.CreateDocument()
    future = manager.GetRef(app.NewObject("UUID", str(uuid.uuid4())))
    def reference(value):
        if value is None:
            return {"empty": True, "undefined": True, "uuid": None}
        empty = bool(value.IsEmpty())
        return {"empty": empty, "undefined": False, "uuid": None if empty else ids.native_id(value)}
    result = {"nativeBusinessWrites": 0, "httpCalls": 0, "agreementInitial": reference(agreement.Ref), "reservedReference": reference(future)}
    agreement.SetNewObjectRef(future)
    result["agreementAfterSetNewObjectRef"] = reference(agreement.Ref)
    agreement.Date = base.com_date(plan["asOf"]); agreement.ДокументОснование = basis.Ref; agreement.ДоговорКонтрагента = basis.ДоговорКонтрагента
    agreement.ЗаполнитьТекущимиДанными(False)
    result["agreementAfterCurrentFill"] = reference(agreement.Ref)
    counter_list = app.Catalogs.АР_СпискиСчетчиков.CreateItem()
    counter_list.Owner = basis.ДоговорКонтрагента; counter_list.Description = "Приборы коммунального учета"
    result["listDocumentBeforeAssign"] = reference(counter_list.Документ)
    counter_list.Документ = agreement.Ref
    result["listDocumentAfterObjectRefAssign"] = reference(counter_list.Документ)
    counter_list.Документ = future
    result["listDocumentAfterReservedRefAssign"] = reference(counter_list.Документ)
    # Compare the normal dated Fill path used by the successful utility fixture.
    normal = manager.CreateDocument(); normal.SetNewObjectRef(future)
    parameters = app.NewObject("Structure"); parameters.Insert("ДоговорКонтрагента", basis.ДоговорКонтрагента); parameters.Insert("Период", base.com_date(plan["asOf"]))
    normal.Fill(parameters)
    result["agreementAfterStandardTypedFill"] = reference(normal.Ref)
    result["nativePassClaimed"] = False
    return result
