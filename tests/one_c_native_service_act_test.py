"""Paid-work/native reconciliation boundaries; native root acceptance is separate."""
from pathlib import Path
import unittest

SRC = Path(__file__).resolve().parents[1] / "integrations/one-c/src"


class NativeWorkTests(unittest.TestCase):
    def test_accepted_work_and_explicit_finance_mapping_precede_document_creation(self):
        code=(SRC/"RentalServiceActs.bsl").read_text("utf-8")
        body=code.split("Procedure CreateRentalServiceAct(",1)[1].split("EndProcedure",1)[0]
        self.assertLess(body.index("RequireRentalAcceptedWork("),body.index(".CreateDocument()"))
        self.assertIn('If Not Finance.createActs Then Raise',body)
        self.assertIn('Finance.organizationId <> Settings.organizationId',body)
        self.assertIn('RentalCurrentRate(Contract.Ref, UnitRef, WorkService.Ref, ActDate)',body)
        accepted=code.split("Procedure RequireRentalAcceptedWork(",1)[1].split("EndProcedure",1)[0]
        self.assertIn('Event.ticketId <> Data.ticketId',accepted)
        self.assertIn('Latest.amount <> Data.total',accepted)
        self.assertIn('LatestKind <> "work_results"',accepted)

    def test_real_posting_is_verified_before_durable_document_link_without_rent_recalculation(self):
        code=(SRC/"RentalServiceActs.bsl").read_text("utf-8")
        self.assertLess(code.index('Doc.Write(DocumentWriteMode.Posting)'),code.index('Proof = ValidateRentalServiceAct'))
        self.assertLess(code.index('Proof = ValidateRentalServiceAct'),code.index('Link.DocumentId ='))
        for forbidden in ['DataExchange.Load','НеКонтролироватьСоответствиеСодержаниюДоговора','РассчитатьПостояннуюЧастьОплаты','РассчитатьПеременнуюЧастьОплаты','DemoLedger','CommitTransaction']:
            self.assertNotIn(forbidden,code)
        self.assertIn('AccumulationRegister.АР_ВзаиморасчетыПоАренде',code)
        self.assertIn('AccountingRegister.Хозрасчетный.RecordsWithExtDimensions',code)
        self.assertIn('Rows.Amount <> Data.total',code)
        self.assertIn('Rows["ОбъектАренды"] <> SettlementUnit',code)
        self.assertIn('Contract["АР_ВестиВзаиморасчетыПоОбъектам"]',code)
        self.assertIn('Contract["АР_ВестиВзаиморасчетыПоУслугам"]',code)

    def test_materials_units_tax_and_native_precision_are_not_silently_reinterpreted(self):
        code=(SRC/"RentalServiceActs.bsl").read_text("utf-8")
        self.assertIn('Input.kind = "material" Then Raise "NATIVE_WORK_MATERIAL_MAPPING_REQUIRED"',code)
        self.assertIn('TrimAll(WorkUnit.Description)',code)
        self.assertIn('Fields["Количество"].Type.AdjustValue(Input.quantity) <> Input.quantity',code)
        self.assertIn('Input.vatRate <> "0" Or Input.vat <> 0',code)
        self.assertIn('If NativeProfileKey() = "rentestate30" Then CreateRentalServiceAct', (SRC/'Acts.bsl').read_text('utf-8'))

    def test_proof_is_read_back_after_commit_and_requires_negotiated_backend_support(self):
        code=(SRC/'NativeTransport.bsl').read_text('utf-8')
        self.assertIn('Remote.Property("nativeServiceActResults")',code)
        self.assertIn('WH_Exchange.GetServiceActDocument(SourceId, Config.Environment, Message.payload.actId)',code)
        self.assertIn('NativeResult.total <> Message.payload.total',code)
        self.assertLess(code.index('NativeResult = JSONDecode(WH_Exchange.GetServiceActDocument'),code.index('Request(Config, "/outbox/" + Message.id + "/ack", Acknowledgement'))

    def test_full_reconciliation_is_complete_immutable_bounded_and_http_runs_outside_transaction(self):
        code=(SRC/'RentalReconciliation.bsl').read_text('utf-8')
        self.assertIn('properties,units,tenants,leases,meters,accounts,statements',code)
        self.assertIn('Items.Count() > 5000',code)
        self.assertIn('StrLen(Encode(Body)) > 2000000',code)
        self.assertLess(code.index('If Not Saved.acknowledged Then'),code.index('For Each Item In BuildItems'))
        self.assertIn('Digest(Saved.body) <> Rows.PayloadHash',code)
        self.assertNotIn('HTTPRequest',code)
        transport=(SRC/'NativeTransport.bsl').read_text('utf-8')
        self.assertIn('Request(Config, "/reconciliation", Body, TraceId)',transport)
        self.assertIn('Item.runId <> Body.runId',transport)


if __name__=='__main__':unittest.main()
