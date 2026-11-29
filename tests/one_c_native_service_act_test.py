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

    def test_paid_service_uses_its_own_dated_native_terms_not_a_later_counter_agreement(self):
        code=(SRC/'RentalServiceActs.bsl').read_text('utf-8')
        terms=code.split('Function RentalWorkServiceTerms(',1)[1].split('EndFunction',1)[0]
        self.assertIn('Договор = &Contract AND ОбъектАренды = &Unit AND Услуга = &Service',terms)
        self.assertIn('NATIVE_WORK_TERMS_AMBIGUOUS',terms)
        self.assertIn('Doc["Контрагент"] <> Contract.Owner',terms)
        self.assertIn('Doc["ДокументОснование"] <> Basis.Ref',terms)
        self.assertIn('BegOfDay(Line["ДатаНачалаСрокаАренды"])',terms)
        self.assertIn('BegOfDay(Line["ДатаОкончанияСрокаАренды"])',terms)
        body=code.split('Procedure CreateRentalServiceAct(',1)[1].split('EndProcedure',1)[0]
        self.assertNotIn('RentalCurrentStatusDocument(',body)
        self.assertLess(body.index('RentalWorkServiceTerms('),body.index('.CreateDocument()'))
        self.assertIn('WorkTerm["СпособНачисления"] <> Rate.method',body)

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
        self.assertIn('Request(Config, "/reconciliation", Body, TraceId, Transport)',transport)
        self.assertIn('Item.runId <> Body.runId',transport)

    def test_manual_exchange_requests_fresh_reconciliation_only_after_capability_verification(self):
        transport=(SRC/'NativeTransport.bsl').read_text('utf-8')
        body=transport.split('Function RunSource(SourceId, Manual = False)',1)[1].split('EndFunction',1)[0]
        forced='If Manual And DocumentOptions.reconciliation Then DocumentOptions.reconciliationDue = True; EndIf;'
        self.assertLess(body.index('Incoming = Verify('),body.index(forced))
        self.assertLess(body.index(forced),body.index('WH_Exchange.QueueAll('))
        reconciliation=(SRC/'RentalReconciliation.bsl').read_text('utf-8')
        self.assertLess(reconciliation.index('If Not Saved.acknowledged Then'),reconciliation.index('If Not Due Then'))


if __name__=='__main__':unittest.main()
