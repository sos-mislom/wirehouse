"""Explicit rental-only0.4.4 above the frozen0.4.3 VAT profile.

File-only transformation; no Native processes, database or network access.
"""
from dataclasses import dataclass
import hashlib
from pathlib import Path
import re

import rental_vat_patch as vat043

VERSION='0.4.4'
PATCH_SHA256='0a852d80217e9fc5e24c188cec3c61f52fe42d187a4449f5818e10cc7016e9c8'
WRAPPER_SHA256='9a127faa009ee6ac1b6670a9ad9eff03c5c4dce2255d2b3265ed0335c78c8344'
MATCHER_SHA256='3f56eee8a3a96dbcdeccb354c8152a3b2e3873337277d9f82b1194b0cc2fb2d9'
GUARD='    If Not ValueIsFilled(Rows["УслугаАренды"]) Or Not ValueIsFilled(Rows["ОбъектАренды"]) Then Return Unknown; EndIf;'
BRANCH='''    If Not ValueIsFilled(Rows["УслугаАренды"]) And Not ValueIsFilled(Rows["ОбъектАренды"]) Then
        Return RentalStatementVATWholeDocument(Rows, Org, Contract);
    EndIf;
'''
ADAPTER043='New Structure("adapterVersion,schemaVersion,autoExport", "0.4.3", 1, True)'
ADAPTER044=ADAPTER043.replace('0.4.3',VERSION)
PRINT043='New Structure("kind,nativeId,layout,configuration,printContract", Kind, DocumentId, Scope.spec.layout, Metadata.Version, 2)'

def require(value,code):
 if not value:raise ValueError(code)
def digest(data):return hashlib.sha256(data).hexdigest()
def normalize(source):return source.removeprefix('\ufeff').replace('\r\n','\n')
def function(source,name):
 values=re.findall(r'(?ms)^Function '+name+r'\([^\n]*\)(?: Export)?\n.*?^EndFunction',source)
 require(len(values)==1,'EXACT_REVIEWED_VAT_SINGLE_FUNCTION_REQUIRED');return values[0]

@dataclass(frozen=True)
class SingleVatPatch:
 patch: str
 parent_proof: dict

 def common_module(self,source):
  previous=function(source,'RentalStatementVAT')
  strict=function(source,'RentalStatementVATMatch')
  require(digest(previous.encode())==WRAPPER_SHA256 and digest(strict.encode())==MATCHER_SHA256,'EXACT_REVIEWED_043_VAT_BRANCHES_REQUIRED')
  require(source.count(ADAPTER043)==1 and previous.count(GUARD)==1 and 'Function RentalStatementVATWholeDocument('not in source,'UNPATCHED_REVIEWED_043_VAT_PROFILE_REQUIRED')
  require(source.count(PRINT043)==1 and source.count('УправлениеПечатью.УбратьПодписьИПечать(Spreadsheet);')==1,'UNCHANGED_REVIEWED_PRINT043_CONTRACT_REQUIRED')
  changed=previous.replace(GUARD,BRANCH+GUARD,1)
  require(changed.replace(BRANCH,'',1)==previous,'STRICT_043_ANALYTICS_PATH_MUST_REMAIN_EXACT')
  result=source.replace(previous,changed,1).replace(ADAPTER043,ADAPTER044,1)
  return result+'\n'+self.patch.rstrip('\n')+'\n'

 def proof(self):
  return {'profile':'rentestate30','adapterVersion':VERSION,'feature':'source_statement_vat_whole_single_row',
   'parent043':self.parent_proof,'patchSha256':PATCH_SHA256,'wrapper043Sha256':WRAPPER_SHA256,
   'strictMatcher043Sha256':MATCHER_SHA256,'wholeNativeTableRowsRequired':1,'wholeActiveNonDepositLedgerContextRowsRequired':1,
   'taxArithmetic':False,'unitServiceInference':False,'nativeProcessesStarted':0,'printContract':2}

def prepare(metadata_root,patch_file=None):
 # Validate the same exact vendor XML/UUID/field ABI as the unchanged043 path.
 parent=vat043.prepare(metadata_root)
 file=Path(patch_file)if patch_file is not None else Path(__file__).with_name('src')/'RentalStatementVATSingle.patch.bsl'
 patch=normalize(file.read_text(encoding='utf-8-sig'))
 require(digest(patch.encode())==PATCH_SHA256,'REVIEWED_VAT_SINGLE_PATCH_CHANGED')
 require(patch.count('New Structure("vatRate,vatAmount", Undefined, Undefined)')==2 and 'New Structure("vatRate,vatAmount", Null, Null)'not in patch,'JSON_UNDEFINED_UNKNOWN_REQUIRED')
 return SingleVatPatch(patch,parent.proof())
