"""Static cross-boundary checks; actual platform/HTTP acceptance stays separate."""
from pathlib import Path
import importlib.util
import re
import tempfile
import unittest
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "integrations/one-c/src"


def body(name, text):
    match = re.search(r"(?:Function|Procedure) " + re.escape(name) + r"\([^\n]*\).*?\n(.*?)(?:EndFunction|EndProcedure)", text, re.S)
    if not match:
        raise AssertionError("native method absent: " + name)
    return match.group(1)


class NativeTransportBoundaryTests(unittest.TestCase):
    def test_secret_privilege_is_scoped_to_fixed_bsp_storage_and_never_form_return(self):
        secrets = (SOURCE / "TransportSecrets.bsl").read_text("utf-8-sig")
        setup = (SOURCE / "TransportSetup.bsl").read_text("utf-8-sig")
        ui = (SOURCE / "TransportUI.bsl").read_text("utf-8-sig")
        self.assertIn('"Wirehouse.Exchange." + SourceId', secrets)
        self.assertNotIn('Ключи = Неопределено', secrets)
        for method in ["LoadToken"]:
            code = body(method, secrets)
            self.assertLess(code.index("Require"), code.index("SetPrivilegedMode(True)"))
            self.assertEqual(code.count("SetPrivilegedMode(WasPrivileged)"), 2)
            self.assertIn('"SourceToken"', code)
            self.assertNotRegex(code, r"(?:ErrorDescription|DetailErrorDescription|ErrorInfo)\(")
        code = body("StoreAndCheckToken", setup)
        self.assertEqual(code.count("SetPrivilegedMode(WasPrivileged)"), 2)
        self.assertIn('"SourceToken"', code)
        self.assertLess(body("Configure", setup).index("RequireAdministrator()"), body("Configure", setup).index("StoreAndCheckToken"))
        exports = re.findall(r"(?:Procedure|Function) (\w+)\([^\n]+\) Export", setup)
        self.assertEqual(exports, ["Configure", "EnableSchedule"])
        self.assertNotRegex(setup, r"WH_(?:TransportSecrets|Transport|ExchangeUI)\.")
        self.assertNotRegex(setup, r"(?:ErrorDescription|DetailErrorDescription|ErrorInfo)\(")
        configure = body("Configure", setup)
        self.assertIn('WriteLogEvent("Wirehouse.Exchange.Setup", EventLogLevel.Error,,, Phase)', configure)
        self.assertIn('Raise Phase', configure)
        self.assertIn('EXCHANGE_SECRET_PRIVILEGE_UNAVAILABLE', setup)
        self.assertNotIn("LoadToken", body("Settings", ui))
        self.assertNotIn("SourceToken", body("Settings", ui))
        self.assertNotIn("SetPrivilegedMode", (SOURCE / "NativeTransport.bsl").read_text("utf-8-sig"))

    def test_transport_never_launches_another_native_client_and_fixes_origins(self):
        code = (SOURCE / "NativeTransport.bsl").read_text("utf-8-sig")
        self.assertNotRegex(code, r"(?i)(COMObject|COMConnector|RunApp|CreateProcess|wscript|powershell)")
        request = body("Request", code)
        self.assertLess(request.index("TransactionActive()"), request.index("OpenConnection(Config)"))
        connection = body("OpenConnection", code)
        self.assertLess(connection.index("TransactionActive()"), connection.index("New HTTPConnection"))
        self.assertIn("OSCertificationAuthorityCertificates", connection)
        self.assertIn('"CRM_REDIRECT_REJECTED"', request)
        self.assertIn("CheckEndpoint(Config.Host", request)
        endpoint = body("CheckEndpoint", code)
        self.assertIn('Host <> "127.0.0.1" Or Port <> 5499', endpoint)
        self.assertIn('Port <> 443', endpoint)
        self.assertEqual(body("ApprovedProductionHost", code).strip(), 'Return "sklad-kontur.92.118.115.96.nip.io";')

    def test_apply_happens_before_ack_and_unknown_errors_are_not_negatively_acknowledged(self):
        code = (SOURCE / "NativeTransport.bsl").read_text("utf-8-sig")
        run = body("RunSource", code)
        self.assertLess(run.index("WH_Exchange.ApplyMessage"), run.index('New Structure("accepted", True)'))
        self.assertIn('If Rejection = "" Then Raise; EndIf;', run)
        self.assertIn('New Structure("accepted,error", False, Rejection)', run)
        self.assertIn("CurrentDate() >= Deadline", run)
        self.assertIn("ReleaseLease(RunId)", run)
        self.assertIn("WH_TransportLease", body("TakeLease", code))
        self.assertIn("Lock.Lock()", body("TakeLease", code))
        self.assertIn("Try", body("RunScheduled", code))
        self.assertIn("EXCHANGE_SOURCE_PASS_FAILED", body("RunScheduled", code))

    def test_native_reading_ack_contains_actual_committed_proof_for_first_and_duplicate_delivery(self):
        run = body("RunSource", (SOURCE / "NativeTransport.bsl").read_text("utf-8-sig"))
        receipt = run.index("WH_Exchange.ApplyMessage")
        proof = run.index("WH_Exchange.GetNativeReading")
        ack = run.index('Acknowledgement.Insert("result", NativeResult)')
        send = run.index('Request(Config, "/outbox/" + Message.id + "/ack", Acknowledgement, TraceId, Transport)')
        self.assertLess(receipt, proof); self.assertLess(proof, ack); self.assertLess(ack, send)
        self.assertIn('If Config.Profile = "rentestate30" And Message.kind = "readings"', run)
        self.assertIn("NativeResult.submissionId <> Message.payload.submissionId", run)
        self.assertIn("NativeResult.meterId <> Message.payload.meterExternalId", run)
        # Duplicates read the same durable proof, never skip a financial result.
        self.assertNotIn("If Not Receipt.duplicate", run)

    def test_retry_eligibility_is_selected_before_top_one_so_an_exhausted_kind_cannot_hide_others(self):
        source = (SOURCE / "Exchange.bsl").read_text("utf-8-sig")
        claim = body("ClaimOutgoing", source)
        query = re.search(r'New Query\("(.*?)"\);', claim, re.S).group(1)
        self.assertIn("AND Attempts < 8 AND NextAttemptAt <= &Now", query)
        self.assertLess(query.index("Attempts < 8"), query.index("ORDER BY"))
        self.assertIn('SourceRecord(SourceId, Environment, True)', claim)
        self.assertIn('Row.Attempts = Row.Attempts + 1', claim)
        self.assertNotIn("Delete", claim)

    def test_generated_transport_is_disabled_opt_in_and_preserves_existing_registers_roles_and_flags(self):
        spec = importlib.util.spec_from_file_location("one_c_transport_builder", ROOT / "scripts/build-one-c.py")
        builder = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(builder)
        md = {"m": "http://v8.1c.ru/8.3/MDClasses"}
        roles = {"r": "http://v8.1c.ru/8.2/roles"}
        with tempfile.TemporaryDirectory() as path:
            plain, transport = Path(path) / "plain", Path(path) / "transport"
            builder.generate(plain)
            builder.generate(transport, native_transport=True)
            self.assertEqual(len(list((plain / "InformationRegisters").glob("*.xml"))), 16)
            self.assertEqual(len(list((transport / "InformationRegisters").glob("*.xml"))), 19)
            for old in (plain / "InformationRegisters").glob("*.xml"):
                self.assertEqual(old.read_bytes(), (transport / "InformationRegisters" / old.name).read_bytes())
            for name in ["Roles/WH_Integration/Ext/Rights.xml", "CommonModules/WH_Exchange.xml"]:
                self.assertEqual((plain / name).read_bytes(), (transport / name).read_bytes())
            for name in ["WH_TransportSecrets", "WH_Transport"]:
                properties = ET.parse(transport / f"CommonModules/{name}.xml").find("m:CommonModule/m:Properties", md)
                self.assertEqual(properties.find("m:ServerCall", md).text, "false")
                self.assertEqual(properties.find("m:ExternalConnection", md).text, "false")
                self.assertEqual(properties.find("m:Privileged", md).text, "false")
            setup_properties = ET.parse(transport / "CommonModules/WH_TransportSetup.xml").find("m:CommonModule/m:Properties", md)
            self.assertEqual(setup_properties.find("m:ExternalConnection", md).text, "true")
            self.assertEqual(setup_properties.find("m:ServerCall", md).text, "false")
            self.assertEqual(setup_properties.find("m:Privileged", md).text, "false")
            job = ET.parse(transport / "ScheduledJobs/WH_AccountingExchange.xml")
            self.assertEqual(job.find(".//{http://v8.1c.ru/8.1/data/core}content").text, "Обмен с сайтом bytrix")
            self.assertEqual(job.find("m:ScheduledJob/m:Properties/m:Key", md).text, "Wirehouse.Exchange")
            self.assertEqual(job.find("m:ScheduledJob/m:Properties/m:Use", md).text, "false")
            self.assertNotIn("Token", (transport / "InformationRegisters/WH_TransportConnections.xml").read_text("utf-8-sig"))
            rights = ET.parse(transport / "Roles/WH_ExchangeOperator/Ext/Rights.xml")
            connection = next(obj for obj in rights.findall("r:object", roles) if obj.find("r:name", roles).text == "InformationRegister.WH_TransportConnections")
            access = {right.find("r:name", roles).text: right.find("r:value", roles).text for right in connection.findall("r:right", roles)}
            self.assertEqual(access, {"Read": "true", "Update": "false"})
            form = transport / "DataProcessors/WH_ExchangeConsole/Forms/MainForm/Ext/Form.xml"
            self.assertNotIn("Token", form.read_text("utf-8-sig"))
            managed_form = {"f": "http://v8.1c.ru/8.3/xcf/logform"}
            source_field = ET.parse(form).find(".//f:InputField[@name='SourceId']", managed_form)
            self.assertEqual(source_field.find("f:ListChoiceMode", managed_form).text, "true")
            for generated in transport.rglob("*.xml"):
                ET.parse(generated)

    def test_native_form_polls_without_replacing_unchanged_tables_and_uses_real_actions(self):
        code = (SOURCE / "TransportForm.bsl").read_text("utf-8-sig")
        refresh = body("RefreshAtServer", code)
        self.assertLess(refresh.index("If Fingerprint <> LastFingerprint"), refresh.index("ValueToFormAttribute"))
        self.assertIn("WH_ExchangeUI.RequestRun(SourceId)", body("StartAtServer", code))
        self.assertIn("WH_ExchangeUI.EnableSchedule", body("SaveScheduleAtServer", code))
        self.assertIn('DetachIdleHandler("PollExchange")', code)
        self.assertNotIn("Token", code)
        sources = body("Sources", (SOURCE / "TransportUI.bsl").read_text("utf-8-sig"))
        self.assertIn("INNER JOIN InformationRegister.WH_TransportConnections", sources)
        self.assertNotIn("LEFT JOIN", sources)
        retry = body("RetryMessage", (SOURCE / "TransportUI.bsl").read_text("utf-8-sig"))
        self.assertIn("WH_Transport.PrepareRetry", retry)
        transport = (SOURCE / "NativeTransport.bsl").read_text("utf-8-sig")
        retry = body("PrepareRetry", transport)
        self.assertLess(retry.index("TakeLease"), retry.index("WH_Exchange.RetryOutgoing"))
        self.assertEqual(retry.count("ReleaseLease(LeaseId)"), 2)
        self.assertNotIn("Delete", retry)

    def test_managed_form_collections_are_converted_not_assigned_as_value_tables(self):
        code = (SOURCE / "TransportForm.bsl").read_text("utf-8-sig")
        refresh = body("RefreshAtServer", code)
        for attribute in ["Runs", "Messages"]:
            self.assertNotRegex(refresh, r"(?m)^\s*" + attribute + r"\s*=")
            self.assertIn('ValueToFormAttribute(Native' + attribute + ', "' + attribute + '")', refresh)
        active = body("ManualIsActive", (SOURCE / "TransportUI.bsl").read_text("utf-8-sig"))
        self.assertIn("BackgroundJobs.FindByUUID", active)
        self.assertIn("Job.State = BackgroundJobState.Active", active)
        self.assertNotIn("Job.Status", active)

    def test_selection_and_poll_never_raise_idle_modals_or_overwrite_incomplete_choices(self):
        code = (SOURCE / "TransportForm.bsl").read_text("utf-8-sig")
        poll = body("PollExchange", code)
        self.assertLess(poll.index("SourceId <> LastValidSourceId"), poll.index("RefreshAtServer()"))
        self.assertIn("Except", poll)
        self.assertNotIn("Raise", poll)
        changed = body("SelectionChangedAtServer", code)
        self.assertIn('Available.Find(SourceId, "SourceId")', changed)
        self.assertIn("SourceId = LastValidSourceId", changed)
        refresh = body("RefreshAtServer", code)
        self.assertNotIn('Raise "SOURCE_NOT_CONFIGURED"', refresh)
        self.assertIn('StatusText = "Выберите подключение из списка"', refresh)
        self.assertIn("Items.SourceId.ListChoiceMode = True", body("OnCreateAtServer", code))

    def test_rental_closure_reads_actual_native_status_not_only_bp_closed_checkbox(self):
        occupancy = (SOURCE / "RentalOccupancy.bsl").read_text("utf-8-sig")
        query = body("RentalEffectiveEndDate", occupancy)
        for field in ["Договор = &Contract", "ОбъектАренды = &Unit", "Услуга = &Service", "ЗаключениеДоговора = &Basis", "ДатаОкончанияАренды"]:
            self.assertIn(field, query)
        self.assertIn("Recorder.Posted", query)
        self.assertNotRegex(query, r"\.(?:Write|Delete)\(")
        terms = body("RentalCurrentStatusDocument", (SOURCE / "RentalTerms.bsl").read_text("utf-8-sig"))
        self.assertIn("SliceLast(&At, Договор = &Contract AND (Регистратор REFS", terms)
        self.assertNotIn(") WHERE Регистратор", terms)
        estate = (SOURCE / "RentEstate.bsl").read_text("utf-8-sig")
        self.assertIn("RentalEffectiveEndDate", body("RentalLeaseData", estate))
        self.assertIn("RentalLeaseHasEnded", body("RentalMeterData", estate))
        self.assertIn("Data.validTo = NativeLease.endDate", body("RentalBuildItems", estate))


if __name__ == "__main__":
    unittest.main()
