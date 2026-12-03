"""Project opt-in row delivery and vendor forms onto the complete Rental 0.4.6 build."""
from pathlib import Path

SRC = Path(__file__).with_name("src")


def apply(source):
    def replace(old, new):
        nonlocal source
        if source.count(old) != 1:
            raise ValueError(f"Expected one native 0.4.6 integration point: {old[:80]}")
        source = source.replace(old, new, 1)

    replace('New Structure("adapterVersion,schemaVersion,autoExport", "0.4.6"',
            'New Structure("adapterVersion,schemaVersion,autoExport", "0.4.7"')
    replace('Row.NextAttemptAt = CurrentDate() + 60;',
            'Row.NextAttemptAt = CurrentDate() + RentalRetrySeconds(Row.Attempts);')
    replace('// Retry eligibility belongs', 'RentalExpireClaims(SourceId);\n        // Retry eligibility belongs')
    replace('Hash = Digest(Items);', 'LegacyHash = Digest(Items);\n            Hash = Digest("delta-v1:" + LegacyHash);')
    replace('            Index = 0;\n            While Index < Items.Count() Do',
            '            RecordOnly = Stream.Selected() And Stream.PayloadHash = LegacyHash;\n'
            '            Items = RentalChangedRows(SourceId, Kind, Items, RecordOnly);\n'
            '            Index = 0;\n            While Index < Items.Count() Do')
    replace('Stream.PayloadHash = Hash; Stream.MessageId = MessageId; Stream.Write();',
            'Stream.PayloadHash = Hash; If Items.Count() > 0 Then Stream.MessageId = MessageId; EndIf; Stream.Write();')
    legal = 'Kind = "rental_invoice" Or Kind = "rental_price_protocol"'
    replace('Else Raise "NATIVE_PRINT_KIND_UNSUPPORTED";', 'Else Return RentalLegalPrintKind(Kind);')
    replace('    Links = New Array; AccessLevel = "context";',
            f'    If {legal} Then Return RentalLegalPrintScope(Kind, Document, Spec, Settings); EndIf;\n'
            '    Links = New Array; AccessLevel = "context";')
    replace('    Data.Insert("accessLevel", Scope.accessLevel);',
            '    Data.Insert("accessLevel", Scope.accessLevel);\n'
            f'    If {legal} Then Return RentalLegalPrintFingerprint(Data, Document, Kind); EndIf;')
    replace('    Documents[Scope.spec.documentName].Печать(References, Parameters, Collection, PrintedObjects, OutputParameters);',
            '    If Scope.spec.documentName = "АР_СчетНаАренду" Then\n'
            '        DataProcessors["ПечатьСчетаНаОплату"].Печать(References, Parameters, Collection, PrintedObjects, OutputParameters);\n'
            '    Else\n'
            '        Documents[Scope.spec.documentName].Печать(References, Parameters, Collection, PrintedObjects, OutputParameters);\n'
            '    EndIf;')
    replace('".pdf", "act", Kind +', '".pdf", ?(Kind = "rental_invoice", "invoice", ?(Kind = "rental_price_protocol", "contract", "act")), Kind +')
    replace('    If Targets.Count() > 1000', '    RentalLegalPrintTargets(Settings, Contracts, Targets);\n    If Targets.Count() > 1000')
    # A missing optional vendor print prerequisite must not stop already
    # prepared original PDFs being claimed and sent to the site.
    replace('        PrepareNativePrint(SourceId, Environment, Target.kind, Target.nativeId);\n        Prepared = Prepared + 1;',
            '        If Target.kind = "rental_invoice" Or Target.kind = "rental_price_protocol" Then\n'
            '            Try\n'
            '                PrepareNativePrint(SourceId, Environment, Target.kind, Target.nativeId);\n'
            '            Except\n'
            '                WriteLogEvent("Bytrix.NativePrint", EventLogLevel.Error,,, Target.kind + ":" + Target.nativeId + " NATIVE_PRINT_PREPARATION_FAILED");\n'
            '                Continue;\n'
            '            EndTry;\n'
            '        Else\n'
            '            PrepareNativePrint(SourceId, Environment, Target.kind, Target.nativeId);\n'
            '        EndIf;\n'
            '        Prepared = Prepared + 1;')
    for name in ['RentalDelta.bsl', 'RentalLegalForms.bsl']:
        source += '\n' + (SRC / name).read_text(encoding='utf-8-sig')
    return source
