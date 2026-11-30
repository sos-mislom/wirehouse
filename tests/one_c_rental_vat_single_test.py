"""Whole-document VAT branch with portable typed platform doubles only.

No Native compiler or actual nonzero-tax claim. Actual scalar acceptance remains
separate; these tests execute the checked-in BSL matching policy.
"""
from copy import deepcopy
import hashlib
import importlib.util
from pathlib import Path
import re
import tempfile
import unittest
from unittest.mock import patch

from one_c_rental_vat_test import ROOT, UNKNOWN, UNDEFINED, SQL_NULL, compile_match, fixture, function
import rental_vat_patch as vat043
import rental_vat_single_patch as single
from one_c_rental_043_features_test import sample_boundary
import rental_print_cleanup as printing

def builder():
 spec=importlib.util.spec_from_file_location('single044builder',ROOT/'scripts/build-one-c.py');m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m);return m

def parent_source():
 with tempfile.TemporaryDirectory()as temp:
  output=Path(temp);builder().generate(output,native_transport=True)
  source=(output/'CommonModules/WH_Exchange/Ext/Module.bsl').read_text(encoding='utf-8-sig')
  source=sample_boundary().common_module(source)
  source=printing.PrintCleanup(printing.MODULE_SHA256,printing.XML_SHA256,printing.PROCEDURE_SHA256).common_module(source)
  return vat043.VatPatch((ROOT/'integrations/one-c/src/RentalStatementVAT.patch.bsl').read_text(encoding='utf-8-sig'),vat043.DOCUMENT_SHA256,vat043.REGISTER_SHA256).common_module(source)

class Table(list):
 def Count(self):return len(self)

class WholeVatTests(unittest.TestCase):
 @classmethod
 def setUpClass(cls):
  cls.source=(ROOT/'integrations/one-c/src/RentalStatementVATSingle.patch.bsl').read_text(encoding='utf-8-sig').replace('\r\n','\n')
  translated=cls.source.replace('Function RentalStatementVATWholeDocumentMatch(', 'Function RentalStatementVATMatch(',1)
  cls.match=staticmethod(compile_match(translated))
 def data(self):
  doc,ledger=fixture();doc['Состав']=Table(doc['Состав']);ledger.update({'УслугаАренды':None,'ОбъектАренды':None});return doc,ledger
 def run_match(self,doc,ledger,count=1):return self.match(doc,ledger,'org1','contract1',count)

 def test_whole_single_row_copies_synthetic_native_rate_and_amount_without_mutation(self):
  doc,ledger=self.data();before=deepcopy((doc,ledger));self.assertEqual(self.run_match(doc,ledger),{'vatRate':'20%','vatAmount':20});self.assertEqual((doc,ledger),before)
 def test_without_vat_and_explicit_zero_rate_remain_distinct(self):
  for rate in ['Без НДС','0%']:
   doc,ledger=self.data();doc['Состав'][0].update({'СтавкаНДС':rate,'СуммаНДС':0});doc['СуммаВключаетНДС']=False
   self.assertEqual(self.run_match(doc,ledger),{'vatRate':rate,'vatAmount':0})
 def test_unknown_is_undefined_never_query_null(self):
  doc,ledger=self.data();unknown=self.run_match(doc,ledger,2)
  self.assertIs(unknown['vatRate'],UNDEFINED);self.assertIs(unknown['vatAmount'],UNDEFINED)
  self.assertNotIn('New Structure("vatRate,vatAmount", Null, Null)',self.source)
 def test_two_whole_rows_reject_even_when_only_one_amount_or_contract_matches(self):
  doc,ledger=self.data();other=deepcopy(doc['Состав'][0]);other.update({'Сумма':999,'ДоговорКонтрагента':'other'});doc['Состав'].append(other)
  self.assertEqual(self.run_match(doc,ledger),UNKNOWN);doc['Состав'][1]['Сумма']=120;self.assertEqual(self.run_match(doc,ledger),UNKNOWN)
 def test_multiple_ledger_context_rows_cannot_be_reduced_by_amount_or_service(self):
  doc,ledger=self.data()
  for count in [0,2,3]:self.assertEqual(self.run_match(doc,ledger,count),UNKNOWN)
  wrapper=function(self.source,'RentalStatementVATWholeDocument')
  for required in ['COUNT(*)','Активность AND NOT Депозит','Регистратор = &Registrar','Организация = &Org','ДоговорКонтрагента = &Contract','Контрагент = &Counterparty']:
   self.assertIn(required,wrapper)
  for forbidden in ['Сумма =','ВидДвижения =','УслугаАренды =','ОбъектАренды =']:self.assertNotIn(forbidden,wrapper)
 def test_partial_or_populated_analytics_do_not_enter_whole_document_branch(self):
  for service,unit in [('service1',None),(None,'unit1'),('service1','unit1')]:
   doc,ledger=self.data();ledger.update({'УслугаАренды':service,'ОбъектАренды':unit});self.assertEqual(self.run_match(doc,ledger),UNKNOWN)
 def test_exact_header_and_effective_line_contract_party_currency_required(self):
  for key,value in [('Организация','other'),('ДоговорКонтрагента','other'),('Контрагент','other'),('ВалютаДокумента','USD'),('КурсВзаиморасчетов',2),('КратностьВзаиморасчетов',100)]:
   doc,ledger=self.data();doc[key]=value;self.assertEqual(self.run_match(doc,ledger),UNKNOWN)
  for key in ['ДоговорКонтрагента','Контрагент']:
   doc,ledger=self.data();doc['Состав'][0][key]='other';self.assertEqual(self.run_match(doc,ledger),UNKNOWN)
 def test_expense_storno_advance_payment_other_settlement_and_unposted_deleted_manual_reject(self):
  for key,value in [('ВидДвижения','expense'),('Сумма',0),('Сумма',-120),('ЗачетАванса',True),('ДокументОплаты','payment'),('ДокументРасчетов','other')]:
   doc,ledger=self.data();ledger[key]=value;self.assertEqual(self.run_match(doc,ledger),UNKNOWN)
  for attr,value in [('Posted',False),('DeletionMark',True)]:
   doc,ledger=self.data();setattr(doc,attr,value);self.assertEqual(self.run_match(doc,ledger),UNKNOWN)
  doc,ledger=self.data();doc['РучнаяКорректировка']=True;self.assertEqual(self.run_match(doc,ledger),UNKNOWN)
 def test_amount_mismatch_and_nonincluded_tax_never_add_or_round(self):
  doc,ledger=self.data();doc['Состав'][0]['Сумма']=100;self.assertEqual(self.run_match(doc,ledger),UNKNOWN)
  doc,ledger=self.data();doc['СуммаВключаетНДС']=False;self.assertEqual(self.run_match(doc,ledger),UNKNOWN)
 def test_invalid_tax_does_not_become_zero(self):
  for key,value in [('СтавкаНДС',None),('СтавкаНДС',UNDEFINED),('СтавкаНДС',SQL_NULL),('СтавкаНДС',''),('СуммаНДС',None),('СуммаНДС','20'),('СуммаНДС',-1),('СуммаНДС',1000000000001)]:
   doc,ledger=self.data();doc['Состав'][0][key]=value;self.assertEqual(self.run_match(doc,ledger),UNKNOWN)
 def test_new_branch_precedes_preserved_strict_guard_and_never_writes_or_synthesizes_analytics(self):
  original=parent_source();new=single.SingleVatPatch(self.source,{}).common_module(original)
  wrapper=function(new,'RentalStatementVAT')
  both='If Not ValueIsFilled(Rows["УслугаАренды"]) And Not ValueIsFilled(Rows["ОбъектАренды"]) Then'
  old='If Not ValueIsFilled(Rows["УслугаАренды"]) Or Not ValueIsFilled(Rows["ОбъектАренды"]) Then Return Unknown; EndIf;'
  self.assertLess(wrapper.index('ЗачетАванса'),wrapper.index(both));self.assertLess(wrapper.index(both),wrapper.index(old))
  self.assertNotRegex(self.source,r'\.(Write|Delete|Post|Записать)\(')
  matcher=function(self.source,'RentalStatementVATWholeDocumentMatch')
  self.assertNotIn(' * ',matcher);self.assertNotIn(' / ',matcher);self.assertNotIn('Round(',matcher)
  self.assertNotRegex(matcher,r'Ledger\["(?:УслугаАренды|ОбъектАренды)"\]\s*=')
 def test_source_pin_matches_complete_reviewed_patch(self):
  self.assertEqual(hashlib.sha256(self.source.encode()).hexdigest(),single.PATCH_SHA256)
 def test_strict_exact_analytics_matcher_remains_byte_content_exact(self):
  self.assertEqual(hashlib.sha256(function(parent_source(),'RentalStatementVATMatch').encode()).hexdigest(),
      'f8b0ec5d8d67243462d1a4654e5954f4c2c3c96e48b42483dc240e498187f67d')

 def test_generated044_changes_only_adapter_version_and_whole_fallback_not043_print_snapshot_or_strict_path(self):
  original=parent_source();new=single.SingleVatPatch(self.source,{}).common_module(original)
  wrapper=single.function(new,'RentalStatementVAT');old=single.function(original,'RentalStatementVAT')
  self.assertEqual(wrapper.replace(single.BRANCH,'',1),old)
  restored=new.removesuffix('\n'+self.source.rstrip('\n')+'\n').replace(wrapper,old,1).replace(single.ADAPTER044,single.ADAPTER043,1)
  self.assertEqual(restored,original)
  for name in ['RentalStatementVATMatch','RentalStatementData','Snapshot','NativePrintBinary','NativePrintFingerprint','NativePrintScope','PrepareNativePrint','ClaimNativePrint']:
   self.assertEqual(single.function(new,name),single.function(original,name))
  self.assertEqual(new.count(single.PRINT043),1)
  with self.assertRaisesRegex(ValueError,'PRINT043_CONTRACT'):single.SingleVatPatch(self.source,{}).common_module(original.replace('Scope.spec.layout, Metadata.Version, 2)','Scope.spec.layout, Metadata.Version, 1)'))
  with self.assertRaises(ValueError):single.SingleVatPatch(self.source,{}).common_module(new)

 def test_missing_any_parent_profile_fails_before_metadata_or_output(self):
  args=['native_transport','rental_period_boundary_metadata','rental_print_cleanup_metadata','rental_vat_metadata']
  for omitted in args:
   with tempfile.TemporaryDirectory()as temp:
    target=Path(temp)/'not-created';values={key:True if key=='native_transport'else Path('never-read')for key in args};values[omitted]=False if omitted=='native_transport'else None
    with self.assertRaisesRegex(ValueError,'single-row VAT0.4.4 requires'):builder().generate(target,rental_vat_single_metadata=Path('never-read'),**values)
    self.assertFalse(target.exists())

 def test_single_metadata_preparation_reuses_frozen043_abi_and_own_patch_pin(self):
  fake=type('Parent',(),{'proof':lambda self:{'frozen043':True}})()
  with patch.object(vat043,'prepare',return_value=fake)as parent:
   prepared=single.prepare(Path('parent-reviewed'));parent.assert_called_once_with(Path('parent-reviewed'))
  self.assertEqual(prepared.proof()['adapterVersion'],'0.4.4');self.assertEqual(prepared.proof()['printContract'],2)
  with tempfile.TemporaryDirectory()as temp,patch.object(vat043,'prepare',return_value=fake):
   file=Path(temp)/'bad.bsl';file.write_text(self.source+'\n// changed',encoding='utf8')
   with self.assertRaisesRegex(ValueError,'SINGLE_PATCH_CHANGED'):single.prepare(Path('parent-reviewed'),file)

if __name__=='__main__':unittest.main()
