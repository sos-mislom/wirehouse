"""Opt-in043 native VAT facts. No vendor module body, Native or network IO.

The default041/042 generator never imports this module. The combined043 owner
must call prepare(metadata_root).common_module(source) only after print043.
"""
from dataclasses import dataclass
import hashlib
from pathlib import Path
import re
import xml.etree.ElementTree as ET

VERSION = '0.4.3'
DOCUMENT = 'АР_НачислениеАренднойПлаты'
REGISTER = 'АР_ВзаиморасчетыПоАренде'
DOCUMENT_UUID = 'e899fccf-8cef-41d4-b10b-e3ea774be8c0'
REGISTER_UUID = '4912fcae-1c39-44e2-bf75-c0c6044f9066'
DOCUMENT_SHA256 = '753a962597ef44a228d17d6441846664d6a01ca72ed6df53ca2e805749a04111'
REGISTER_SHA256 = '0d1f0068b6283fda8a526a127c45cfd678ca2c5b2b94fd2be6fb776d7aee5314'
STATEMENT_SHA256 = 'a7d7bb466fe1b939cb0f39b6d83bbaa6afa3ff6190ea18c0ddfc1041bd5afb03'
PATCH_SHA256 = 'd767f9b3653f331a937398f4ab8009f8959dca349e2dcdf14e5e8aad1b0c8e59'
NS = '{http://v8.1c.ru/8.3/MDClasses}'
V8 = '{http://v8.1c.ru/8.1/data/core}'
OLD_QUERY = 'SELECT Период, Регистратор, НомерСтроки, ВидДвижения, Сумма, УслугаАренды FROM AccumulationRegister.АР_ВзаиморасчетыПоАренде'
NEW_QUERY = 'SELECT Период, Регистратор, НомерСтроки, ВидДвижения, Сумма, УслугаАренды, ОбъектАренды, Контрагент, Валюта, ЗачетАванса, ДокументОплаты, ДокументРасчетов FROM AccumulationRegister.АР_ВзаиморасчетыПоАренде'
OLD_LINE = '            Line = New Structure("service,amount,externalId,status", Left(Service, 300), Delta, NativeId(Rows["Регистратор"]) + ":" + Format(Rows["НомерСтроки"], "NG=0"), "active"); Lines.Add(Line);'
NEW_LINE = '\n'.join([OLD_LINE.removesuffix(' Lines.Add(Line);'),
 '            NativeTax = RentalStatementVAT(Rows, Org.Ref, Contract.Ref);',
 '            Line.Insert("vatRate", NativeTax.vatRate); Line.Insert("vatAmount", NativeTax.vatAmount);',
 '            Lines.Add(Line);'])
ADAPTER043 = 'New Structure("adapterVersion,schemaVersion,autoExport", "0.4.3", 1, True)'
DOC_FIELDS = {
 'Организация':'cfg:CatalogRef.Организации','Контрагент':'cfg:CatalogRef.Контрагенты',
 'ДоговорКонтрагента':'cfg:CatalogRef.ДоговорыКонтрагентов','ВалютаДокумента':'cfg:CatalogRef.Валюты',
 'КурсВзаиморасчетов':'xs:decimal','КратностьВзаиморасчетов':'xs:decimal','РучнаяКорректировка':'xs:boolean','СуммаВключаетНДС':'xs:boolean',
}
TABLE_FIELDS = {'ОбъектАренды':'cfg:CatalogRef.АР_ОбъектыАренды','Номенклатура':'cfg:CatalogRef.Номенклатура',
 'Контрагент':'cfg:CatalogRef.Контрагенты','ДоговорКонтрагента':'cfg:CatalogRef.ДоговорыКонтрагентов',
 'Сумма':'xs:decimal','СтавкаНДС':'cfg:EnumRef.СтавкиНДС','СуммаНДС':'xs:decimal'}
REGISTER_FIELDS = {'Организация':('Dimension','cfg:CatalogRef.Организации'),
 'ДоговорКонтрагента':('Dimension','cfg:CatalogRef.ДоговорыКонтрагентов'),
 'Контрагент':('Dimension','cfg:CatalogRef.Контрагенты'),'УслугаАренды':('Dimension','cfg:CatalogRef.Номенклатура'),
 'ОбъектАренды':('Dimension','cfg:CatalogRef.АР_ОбъектыАренды'),'Валюта':('Dimension','cfg:CatalogRef.Валюты'),
 'Депозит':('Dimension','xs:boolean'),'Сумма':('Resource','xs:decimal'),'ЗачетАванса':('Attribute','xs:boolean')}

def require(value, code):
 if not value: raise ValueError(code)
def digest(value): return hashlib.sha256(value).hexdigest()
def normalize(value): return value.removeprefix('\ufeff').replace('\r\n','\n')
def field(objects, kind, name):
 matches=[x for x in objects.findall(NS+kind) if x.findtext(NS+'Properties/'+NS+'Name')==name]
 require(len(matches)==1,'EXACT_NATIVE_VAT_FIELD_REQUIRED')
 return matches[0]
def field_type(objects,kind,name,expected):
 node=field(objects,kind,name);types=node.findall(NS+'Properties/'+NS+'Type/'+V8+'Type')
 require([t.text for t in types]==[expected],'EXACT_NATIVE_VAT_FIELD_TYPE_REQUIRED')
 return node
def metadata_object(data,kind,name,uuid):
 node=ET.fromstring(data.decode('utf-8-sig')).find(NS+kind)
 require(node is not None and node.get('uuid')==uuid and node.findtext(NS+'Properties/'+NS+'Name')==name,'EXACT_NATIVE_VAT_METADATA_REQUIRED')
 children=node.find(NS+'ChildObjects');require(children is not None,'NATIVE_VAT_CHILDREN_REQUIRED')
 return children

@dataclass(frozen=True)
class VatPatch:
 patch: str
 document_sha256: str
 register_sha256: str

 def common_module(self, source):
  matches=list(re.finditer(r'(?m)^Function RentalStatementData\([^\n]*\)\n.*?^EndFunction',source,re.S))
  require(len(matches)==1 and digest(matches[0].group().encode())==STATEMENT_SHA256,'EXACT_REVIEWED_RENTAL_STATEMENT_REQUIRED')
  require(source.count(ADAPTER043)==1,'COMBINED_PRINT043_PROFILE_REQUIRED')
  require('Function RentalStatementVAT(' not in source and source.count(OLD_QUERY)==1 and source.count(OLD_LINE)==1,'UNPATCHED_RENTAL_STATEMENT_VAT_REQUIRED')
  body=matches[0].group().replace(OLD_QUERY,NEW_QUERY,1).replace(OLD_LINE,NEW_LINE,1)
  return source[:matches[0].start()]+body+source[matches[0].end():]+'\n'+self.patch.rstrip('\n')+'\n'

 def proof(self):
  return {'profile':'rentestate30','adapterVersion':VERSION,'feature':'source_statement_vat',
   'document':DOCUMENT,'documentUuid':DOCUMENT_UUID,'documentXmlSha256':self.document_sha256,
   'register':REGISTER,'registerUuid':REGISTER_UUID,'registerXmlSha256':self.register_sha256,
   'statementFunctionSha256':STATEMENT_SHA256,'patchSha256':PATCH_SHA256,
   'taxArithmetic':False,'vendorObjectsModified':0,'nativeProcessesStarted':0,
   'ambiguousAndSplitRows':'null','nonIncludedNonzeroGrossMismatch':'null'}

def prepare(metadata_root, patch_file=None):
 root=Path(metadata_root)
 document=(root/'Documents'/(DOCUMENT+'.xml')).read_bytes()
 register=(root/'AccumulationRegisters'/(REGISTER+'.xml')).read_bytes()
 require(digest(document)==DOCUMENT_SHA256,'EXACT_NATIVE_VAT_DOCUMENT_XML_REQUIRED')
 require(digest(register)==REGISTER_SHA256,'EXACT_NATIVE_VAT_REGISTER_XML_REQUIRED')
 children=metadata_object(document,'Document',DOCUMENT,DOCUMENT_UUID)
 for name,expected in DOC_FIELDS.items():field_type(children,'Attribute',name,expected)
 table=field(children,'TabularSection','Состав').find(NS+'ChildObjects')
 require(table is not None,'NATIVE_VAT_TABLE_FIELDS_REQUIRED')
 for name,expected in TABLE_FIELDS.items():field_type(table,'Attribute',name,expected)
 children=metadata_object(register,'AccumulationRegister',REGISTER,REGISTER_UUID)
 for name,(kind,expected)in REGISTER_FIELDS.items():field_type(children,kind,name,expected)
 # These native settlement attributes are union types; require the exact
 # supported document type in the pinned vendor metadata, not a guessed field.
 for name in ['ДокументОплаты','ДокументРасчетов']:
  node=field(children,'Attribute' if name=='ДокументОплаты' else 'Dimension',name)
  types=[t.text for t in node.findall(NS+'Properties/'+NS+'Type/'+V8+'Type')]
  require(types and all(t.startswith('cfg:DocumentRef.')for t in types),'NATIVE_SETTLEMENT_REFERENCE_TYPES_REQUIRED')
  if name=='ДокументРасчетов':require('cfg:DocumentRef.'+DOCUMENT in types,'NATIVE_SELF_SETTLEMENT_REFERENCE_REQUIRED')
 file=Path(patch_file)if patch_file is not None else Path(__file__).with_name('src')/'RentalStatementVAT.patch.bsl'
 patch=normalize(file.read_text(encoding='utf-8-sig'))
 require(digest(patch.encode())==PATCH_SHA256,'REVIEWED_RENTAL_VAT_PATCH_CHANGED')
 return VatPatch(patch,digest(document),digest(register))
