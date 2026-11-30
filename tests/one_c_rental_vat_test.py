"""Execute the checked-in VAT matcher with narrow platform doubles.

No Native process, database or network is used. The fail-closed translator is
not a 1C compiler or a second handwritten matching policy.
"""
from contextlib import ExitStack
from copy import deepcopy
import hashlib, importlib.util, json
from pathlib import Path
import re, sys, tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import xml.etree.ElementTree as ET

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'integrations/one-c'))
import rental_vat_patch as vat

# 1C Undefined and native-query NULL are DIFFERENT runtime types. Keeping
# separate sentinels prevents the pure matcher from concealing that boundary.
UNDEFINED = object()
SQL_NULL = object()
UNKNOWN = {'vatRate':UNDEFINED,'vatAmount':UNDEFINED}

def function(source,name):
 match=re.search(r'(?m)^Function '+name+r'\([^\n]*\)\n(.*?)\nEndFunction',source,re.S)
 if match is None:raise AssertionError('Missing checked-in BSL function')
 return match.group(1)
def expr(value):
 value=value.replace('New Structure(', 'NewStructure(').replace('<>','!=')
 value=re.sub(r'\b(Undefined|Null|And|Or|Not)\b',lambda m:{'Undefined':'UNDEFINED','Null':'SQL_NULL','And':'and','Or':'or','Not':'not'}[m[0]],value)
 return re.sub(r'(?<![<>=!])=(?!=)','==',value)
def action(value):
 value=value.removesuffix(';')
 if value.startswith('Return '):return 'return '+expr(value[7:])
 if re.fullmatch(r'\w+ = .*',value):
  name,expression=value.split(' = ',1);return name+' = '+expr(expression)
 raise AssertionError('Unsupported BSL action: '+value)
def compile_match(source):
 code=['def actual(Doc, Ledger, Org, Contract, LedgerCount):'];level=1
 for raw in function(source,'RentalStatementVATMatch').splitlines():
  statement=raw.strip()
  if not statement or statement.startswith('//'):continue
  if statement in ['EndDo;','EndIf;']:level-=1;continue
  if statement.startswith('If ')and statement.endswith(' EndIf;'):
   condition,body=statement[3:-7].split(' Then ',1)
   code.append('    '*level+'if '+expr(condition)+':');code.append('    '*(level+1)+action(body));continue
  if statement.startswith('If ')and statement.endswith(' Then'):
   code.append('    '*level+'if '+expr(statement[3:-5])+':');level+=1;continue
  loop=re.fullmatch(r'For Each (\w+) In (.+) Do',statement)
  if loop:code.append('    '*level+'for '+loop[1]+' in '+expr(loop[2])+':');level+=1;continue
  code.append('    '*level+action(statement))
 if level!=1:raise AssertionError('Unbalanced checked-in BSL')
 number=lambda v:isinstance(v,(int,float))and not isinstance(v,bool)
 scope={'NewStructure':lambda keys,*v:dict(zip(keys.split(','),v)),'UNDEFINED':UNDEFINED,'SQL_NULL':SQL_NULL,
  'TypeOf':lambda v:'Number'if number(v)else type(v).__name__,'Type':lambda s:s,
  'ValueIsFilled':lambda v:v is not None and v is not UNDEFINED and v is not SQL_NULL and v!='','TrimAll':lambda v:v.strip(),'String':str,'StrLen':len,
  'AccumulationRecordType':SimpleNamespace(Receipt='receipt')}
 exec(compile('\n'.join(code),'<checked-in RentalStatementVATMatch BSL>','exec'),scope)
 return scope['actual']
class Document(dict):
 Posted=True;DeletionMark=False;Ref='doc1'
def fixture():
 line={'ОбъектАренды':'unit1','Номенклатура':'service1','Контрагент':None,'ДоговорКонтрагента':None,
  'Сумма':120,'СтавкаНДС':'20%','СуммаНДС':20}
 doc=Document({'Организация':'org1','ВалютаДокумента':'RUB','КурсВзаиморасчетов':1,'КратностьВзаиморасчетов':1,
  'РучнаяКорректировка':False,'СуммаВключаетНДС':True,'ДоговорКонтрагента':'contract1','Контрагент':'party1','Состав':[line]})
 ledger={'ВидДвижения':'receipt','Сумма':120,'ЗачетАванса':False,'ДокументОплаты':None,'ДокументРасчетов':'doc1',
  'Контрагент':'party1','УслугаАренды':'service1','ОбъектАренды':'unit1','Валюта':'RUB'}
 return doc,ledger
def field_xml(parent,kind,name,types):
 node=ET.SubElement(parent,vat.NS+kind);properties=ET.SubElement(node,vat.NS+'Properties');ET.SubElement(properties,vat.NS+'Name').text=name
 type_node=ET.SubElement(properties,vat.NS+'Type')
 for value in types:ET.SubElement(type_node,vat.V8+'Type').text=value
 return node
def metadata(root):
 values=[]
 for kind,name,uuid,folder in [('Document',vat.DOCUMENT,vat.DOCUMENT_UUID,'Documents'),('AccumulationRegister',vat.REGISTER,vat.REGISTER_UUID,'AccumulationRegisters')]:
  wrapper=ET.Element(vat.NS+'MetaDataObject');node=ET.SubElement(wrapper,vat.NS+kind,uuid=uuid);pr=ET.SubElement(node,vat.NS+'Properties');ET.SubElement(pr,vat.NS+'Name').text=name;children=ET.SubElement(node,vat.NS+'ChildObjects')
  if kind=='Document':
   for n,t in vat.DOC_FIELDS.items():field_xml(children,'Attribute',n,[t])
   section=field_xml(children,'TabularSection','Состав',[]);table=ET.SubElement(section,vat.NS+'ChildObjects')
   for n,t in vat.TABLE_FIELDS.items():field_xml(table,'Attribute',n,[t])
  else:
   for n,(k,t)in vat.REGISTER_FIELDS.items():field_xml(children,k,n,[t])
   field_xml(children,'Attribute','ДокументОплаты',['cfg:DocumentRef.ПоступлениеНаРасчетныйСчет'])
   field_xml(children,'Dimension','ДокументРасчетов',['cfg:DocumentRef.'+vat.DOCUMENT])
  path=root/folder/(name+'.xml');path.parent.mkdir(parents=True,exist_ok=True);data=ET.tostring(wrapper);path.write_bytes(data);values.append((path,hashlib.sha256(data).hexdigest()))
 return values
class VatTests(unittest.TestCase):
 @classmethod
 def setUpClass(cls):
  cls.source=(ROOT/'integrations/one-c/src/RentalStatementVAT.patch.bsl').read_text(encoding='utf-8-sig');cls.match=staticmethod(compile_match(cls.source))
 def run_match(self,doc,ledger,count=1):return self.match(doc,ledger,'org1','contract1',count)
 def test_actual_native_whole_line_copies_rate_and_tax_without_mutation(self):
  doc,ledger=fixture();before=deepcopy((doc,ledger));result=self.run_match(doc,ledger)
  self.assertEqual(result,{'vatRate':'20%','vatAmount':20});self.assertEqual((doc,ledger),before)
 def test_native_without_vat_and_explicit_zero_stay_distinct(self):
  for rate in ['Без НДС','0%']:
   doc,ledger=fixture();doc['Состав'][0].update({'СтавкаНДС':rate,'СуммаНДС':0});doc['СуммаВключаетНДС']=False
   self.assertEqual(self.run_match(doc,ledger),{'vatRate':rate,'vatAmount':0})
 def test_multiple_native_lines_even_same_amount_are_ambiguous(self):
  doc,ledger=fixture();doc['Состав'].append(deepcopy(doc['Состав'][0]));self.assertEqual(self.run_match(doc,ledger),UNKNOWN)
 def test_multiple_services_units_and_contracts_do_not_steal_tax(self):
  doc,ledger=fixture();selected=doc['Состав'][0]
  for key,value in [('ОбъектАренды','unit2'),('Номенклатура','service2'),('ДоговорКонтрагента','contract2'),('Контрагент','party2')]:
   other=deepcopy(selected);other[key]=value;other['СуммаНДС']=999;doc['Состав'].append(other)
  self.assertEqual(self.run_match(doc,ledger),{'vatRate':'20%','vatAmount':20})
 def test_split_register_advance_expense_storno_manual_correction_are_unknown(self):
  for modify,count in [(lambda d,l:None,0),(lambda d,l:None,2),(lambda d,l:l.update({'ЗачетАванса':True}),1),
   (lambda d,l:l.update({'ДокументОплаты':'payment'}),1),(lambda d,l:l.update({'ВидДвижения':'expense'}),1),
   (lambda d,l:l.update({'Сумма':-120}),1),(lambda d,l:d.update({'РучнаяКорректировка':True}),1)]:
   doc,ledger=fixture();modify(doc,ledger);self.assertEqual(self.run_match(doc,ledger,count),UNKNOWN)
 def test_nonincluded_nonzero_vat_is_not_added_to_net_or_apportioned(self):
  doc,ledger=fixture();doc['СуммаВключаетНДС']=False;doc['Состав'][0]['Сумма']=100
  self.assertEqual(self.run_match(doc,ledger),UNKNOWN)
  doc['Состав'][0]['Сумма']=120 # even a coincidental net amount must not pass
  self.assertEqual(self.run_match(doc,ledger),UNKNOWN)
 def test_exact_source_org_party_unit_service_currency_and_document_required(self):
  for key,value in [('Валюта','USD'),('ДокументРасчетов','otherdoc'),('Контрагент','otherparty'),('УслугаАренды','other'),('ОбъектАренды','other')]:
   doc,ledger=fixture();ledger[key]=value;self.assertEqual(self.run_match(doc,ledger),UNKNOWN)
  for key,value in [('Организация','other'),('КурсВзаиморасчетов',2),('КратностьВзаиморасчетов',100)]:
   doc,ledger=fixture();doc[key]=value;self.assertEqual(self.run_match(doc,ledger),UNKNOWN)
 def test_unposted_deleted_unknown_or_invalid_tax_not_exported(self):
  for key,value in [('СтавкаНДС',None),('СтавкаНДС',UNDEFINED),('СтавкаНДС',SQL_NULL),('СтавкаНДС',''),('СуммаНДС',None),('СуммаНДС','20'),('СуммаНДС',-1)]:
   doc,ledger=fixture();doc['Состав'][0][key]=value;self.assertEqual(self.run_match(doc,ledger),UNKNOWN)
  for attr in ['Posted','DeletionMark']:
   doc,ledger=fixture();setattr(doc,attr,False if attr=='Posted'else True);self.assertEqual(self.run_match(doc,ledger),UNKNOWN)
 def test_unknown_fields_keep_json_null_slots_without_native_sql_null(self):
  # This is a typed writer double, not the native platform acceptance gate.
  # Root separately executes WriteJSON with both actual native types.
  def json_value(value):
   if value is UNDEFINED:return None
   if value is SQL_NULL:raise TypeError('Native SQL NULL is not a JSON scalar')
   if isinstance(value,dict):return {k:json_value(v)for k,v in value.items()}
   return value
  self.assertEqual(expr('Null'),'SQL_NULL');self.assertEqual(expr('Undefined'),'UNDEFINED')
  doc,ledger=fixture();unknown=self.run_match(doc,ledger,2)
  self.assertIs(unknown['vatRate'],UNDEFINED);self.assertIs(unknown['vatAmount'],UNDEFINED)
  self.assertEqual(json.loads(json.dumps(json_value(unknown))),{'vatRate':None,'vatAmount':None})
  with self.assertRaises(TypeError):json_value({'vatRate':SQL_NULL,'vatAmount':SQL_NULL})
  doc['Состав'][0].update({'СтавкаНДС':'Без НДС','СуммаНДС':0})
  self.assertEqual(json.loads(json.dumps(json_value(self.run_match(doc,ledger)))),{'vatRate':'Без НДС','vatAmount':0})
  self.assertEqual(self.source.count('New Structure("vatRate,vatAmount", Undefined, Undefined)'),2)
  self.assertNotIn('New Structure("vatRate,vatAmount", Null, Null)',self.source)
 def test_unknown_registrar_no_tax_queries_or_document_writes(self):
  wrapper=function(self.source,'RentalStatementVAT')
  self.assertLess(wrapper.index('Metadata().Name'),wrapper.index('New Query('));self.assertLess(wrapper.index('ЗачетАванса'),wrapper.index('.GetObject()'))
  for predicate in ['Регистратор = &Registrar','Организация = &Org','ДоговорКонтрагента = &Contract','Контрагент = &Counterparty','УслугаАренды = &Service','ОбъектАренды = &Unit','Активность AND NOT Депозит']:
   self.assertIn(predicate,wrapper)
  self.assertNotRegex(self.source,r'\.(Write|Delete|Post|Записать)\(')
 def test_metadata_hash_identity_and_actual_field_types_fail_closed(self):
  with tempfile.TemporaryDirectory()as tmp:
   root=Path(tmp);files=metadata(root)
   with patch.object(vat,'DOCUMENT_SHA256',files[0][1]),patch.object(vat,'REGISTER_SHA256',files[1][1]):
    prepared=vat.prepare(root);self.assertEqual(prepared.proof()['taxArithmetic'],False)
    path=files[0][0];tree=ET.parse(path)
    changed=next(n for n in tree.findall('.//'+vat.V8+'Type')if n.text=='cfg:EnumRef.СтавкиНДС')
    changed.text='xs:string';tree.write(path,encoding='utf8')
    with self.assertRaisesRegex(ValueError,'DOCUMENT_XML'):vat.prepare(root)
    with patch.object(vat,'DOCUMENT_SHA256',hashlib.sha256(path.read_bytes()).hexdigest()):
     with self.assertRaisesRegex(ValueError,'FIELD_TYPE'):vat.prepare(root)
 def test_only_statement_projection_changes_and_patch_requires_explicit043(self):
  spec=importlib.util.spec_from_file_location('vat_builder',ROOT/'scripts/build-one-c.py');builder=importlib.util.module_from_spec(spec);spec.loader.exec_module(builder)
  prepared=vat.VatPatch(self.source,vat.DOCUMENT_SHA256,vat.REGISTER_SHA256)
  with tempfile.TemporaryDirectory()as tmp:
   target=Path(tmp)/'default';builder.generate(target,native_transport=True);before=(target/'CommonModules/WH_Exchange/Ext/Module.bsl').read_text(encoding='utf-8-sig')
   with self.assertRaisesRegex(ValueError,'COMBINED_PRINT043'):prepared.common_module(before)
   source=before.replace('"0.4.1", 1, True)','"0.4.3", 1, True)',1);after=prepared.common_module(source)
   restored=after.removesuffix('\n'+self.source.rstrip('\n')+'\n').replace(vat.NEW_QUERY,vat.OLD_QUERY,1).replace(vat.NEW_LINE,vat.OLD_LINE,1)
   self.assertEqual(restored,source)
   for name in ['Snapshot','StoreRentalReading','NativePrintBinary']:
    self.assertEqual(function(source,name)if name!='StoreRentalReading'else re.search(r'Procedure StoreRentalReading\(.*?EndProcedure',source,re.S).group(),function(after,name)if name!='StoreRentalReading'else re.search(r'Procedure StoreRentalReading\(.*?EndProcedure',after,re.S).group())
   with self.assertRaisesRegex(ValueError,'STATEMENT_REQUIRED'):prepared.common_module(source.replace('Charged = Charged + Delta;','Charged = Charged + Delta + 1;'))
if __name__=='__main__':unittest.main()
