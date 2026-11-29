"""Root-owned, journaled finance documents in the explicit rental COPY only.

Default is a pure dry-run. Native application access is exclusively attach or
explicit guarded batch. Never writes accounting/accumulation movements, never
sets DataExchange.Load/ManualCorrection and never calls a bank or CRM service.
"""
import argparse
import calendar
import copy
import datetime as dt
from decimal import Decimal, ROUND_HALF_UP
import importlib.util
import json
import ntpath
import os
from pathlib import Path
import re
import sys
from types import SimpleNamespace
import uuid

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("wirehouse_seed_native", Path(__file__).with_name("seed-native.py"))
base = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = base
spec.loader.exec_module(base)
SeedError, digest, save_json = base.SeedError, base.digest, base.save_json

ACCRUAL = "Document.АР_НачислениеАренднойПлаты"
PAYMENT = "Document.ПоступлениеНаРасчетныйСчет"
INVOICE = "Document.АР_СчетНаАренду"
TERMINATION = "Document.АР_РасторжениеДоговораАренды"
DEPOSIT_CONSTANT = "АР_ОсновнаяУслугаДляНачисленияДепозита"
CONFIGURATION_REGISTERS = frozenset({"УчетнаяПолитика", "НастройкиСистемыНалогообложения", "НастройкиУчетаУСН", "НастройкиУчетаНДС", "СчетаУчетаНоменклатуры"})


def fictional_bank_account(prefix, bic, *, correspondent=False):
    """Checksum-shaped fictional fixture, never an instruction to transfer money."""
    if not re.fullmatch(r"\d{20}", prefix) or not re.fullmatch(r"\d{9}", bic):
        raise SeedError("INVALID_FICTIONAL_BANK_ACCOUNT_SEED")
    control = "0" + bic[4:6] if correspondent else bic[-3:]
    for digit in "0123456789":
        candidate = prefix[:8] + digit + prefix[9:]
        if sum(int(c) * (7, 1, 3)[i % 3] for i, c in enumerate(control + candidate)) % 10 == 0:
            return candidate
    raise SeedError("FICTIONAL_BANK_CHECKSUM_NOT_FOUND")


def com_undefined():
    import pythoncom
    from win32com.client import VARIANT
    return VARIANT(pythoncom.VT_EMPTY, None)


def money(value):
    return format(Decimal(str(value)).quantize(Decimal(".01"), rounding=ROUND_HALF_UP), "f")


def period_dates(period):
    if not re.fullmatch(r"20\d{2}-(0[1-9]|1[0-2])", period):
        raise SeedError("INVALID_FINANCE_PERIOD")
    year, month = map(int, period.split("-"))
    return dt.date(year, month, 1).isoformat(), dt.date(year, month, calendar.monthrange(year, month)[1]).isoformat()


def build_plan(seed, periods, *, include_deposit=True, termination_key=None, bootstrap=False, deposit_amount_minor=None, lease_key=None):
    namespace = uuid.UUID(seed["namespace"])
    leases = [r for r in seed["rows"] if r["metadata"] == "Document.АР_ЗаключениеДоговораАренды"]
    if not leases:
        raise SeedError("NATIVE_LEASE_SEED_REQUIRED")
    if lease_key is None:
        lease = leases[0]  # Preserve the original v1 plan and all issued UUIDs.
    else:
        matching = [r for r in leases if r["key"] == lease_key]
        if len(matching) != 1:
            raise SeedError("EXACT_MANIFEST_LEASE_KEY_REQUIRED")
        lease = matching[0]
    shared_anchor = leases[0]
    def organization_of(item):
        value = item["fields"].get("Организация", {})
        return seed.get("prerequisiteRefs", {}).get(value.get("key"), {}) if value.get("kind") == "resolved_prerequisite" else value
    organization_anchor = next((item for item in leases if organization_of(item) == organization_of(lease)), lease)
    rows = []
    def add(operation, metadata, key, **values):
        row = {"operation": operation, "metadata": metadata, "key": key,
               "logicalId": str(uuid.uuid5(namespace, "native-finance/v1/" + key)),
               "lease": lease, **values}
        rows.append(row)
        return row
    if bootstrap:
        organization = lease["fields"].get("Организация", {})
        if organization.get("kind") == "resolved_prerequisite":
            organization = seed.get("prerequisiteRefs", {}).get(organization.get("key"), {})
        if organization.get("kind") != "reference" or organization.get("metadata") != "Catalog.Организации":
            raise SeedError("EXPLICIT_SEEDED_ORGANIZATION_REQUIRED")
        if not any(r["metadata"] == "Catalog.Организации" and r["logicalId"] == organization["logicalId"] for r in seed["rows"]):
            raise SeedError("ONLY_MANIFEST_OWNED_ORGANIZATION_BOOTSTRAP_ALLOWED")
        bic = "044599001"
        # Shared objects retain the original manifest anchor in their durable
        # definition. Selecting another lease must not redefine the same bank.
        bank = add("fictional_bank", "Catalog.Банки", "configuration/fictional-bank", lease=shared_anchor, fields={"Code": bic, "Description": "Горизонт Финанс Банк", "Город": "Москва", "КоррСчет": fictional_bank_account("30101810000000000001", bic, correspondent=True)})
        add("fictional_bank_account", "Catalog.БанковскиеСчета", "configuration/bank-account/" + organization["logicalId"], lease=organization_anchor, organization=organization, bankId=bank["logicalId"], number=fictional_bank_account("40702810000000000001", bic))
        group = add("nomenclature_group", "Catalog.НоменклатурныеГруппы", "configuration/rental-group", lease=shared_anchor, fields={"Description": "Аренда недвижимости", "СпособУчетаНДС": base.enumeration("СпособыУчетаНДС", "УчитываетсяВCтоимости")})
        effective = min(period_dates(p)[0] for p in periods)[:4] + "-01-01"
        def setting(name, fields, dimensions=None, **options):
            return add("configuration", "InformationRegister." + name, "configuration/" + organization["logicalId"] + "/" + name, lease=organization_anchor, organization=organization, dimensions={"Организация": organization, **(dimensions or {})}, fields=fields, effectiveOn=effective, reuseMatchingConfiguration=True, **options)
        setting("НастройкиСистемыНалогообложения", {"СистемаНалогообложения": base.enumeration("СистемыНалогообложения", "Упрощенная"), "ДатаПереходаНаУСН": {"kind": "date", "iso": effective}, "ПрименяетсяУСН": True, "ПрименяетсяУСНДоходы": True, "ОбъектНалогообложенияУСН": base.enumeration("ОбъектыНалогообложенияПоУСН", "Доходы"), "ПлательщикНалогаНаПрибыль": False, "ПлательщикНДФЛ": False, "ПлательщикЕНВД": False, "ПрименяетсяУСНПатент": False, "ПрименяетсяОсобыйПорядокНалогообложения": False, "ПрименяетсяУСНДоходыМинусРасходы": False, "ПлательщикНДС": False, "ПрименяетсяНалогНаПрофессиональныйДоход": False, "ПрименяетсяАУСН": False, "ПрименяетсяАУСНДоходы": False, "ПлательщикНДСПрименяющийУСН": False})
        setting("НастройкиУчетаУСН", {"СтавкаНалога": base.decimal(6), "НалоговыеКаникулы": False})
        setting("НастройкиУчетаНДС", {"ПрименяетсяОсвобождениеОтУплатыНДС": True})
        # Normal organization creation already initializes this native policy.
        # Its inventory/cost/expense choices are unrelated to the approved tax
        # scenario and must be read/preserved, never replaced by our preference.
        setting("УчетнаяПолитика", {}, requireExistingConfiguration=True, preserveNativeDefaults=True)
        setting("СчетаУчетаНоменклатуры", {"СчетДоходовОтРеализации": {"kind": "account", "code": "90.01.1"}, "СчетРасходовОтРеализации": {"kind": "account", "code": "90.02.1"}, "СчетУчетаНДСПоРеализации": {"kind": "account", "code": "90.03"}, "Субконто1": base.reference(group["metadata"], group["logicalId"]), "СпособУчетаНДС": base.enumeration("СпособыУчетаНДС", "УчитываетсяВCтоимости")}, {"ВидНоменклатуры": {"kind": "resolved_prerequisite", "key": "nomenclatureKind/service"}})
    if deposit_amount_minor is not None:
        if not include_deposit or type(deposit_amount_minor) is not int or not 0 < deposit_amount_minor <= 100000000:
            raise SeedError("INVALID_EXPLICIT_FICTIONAL_DEPOSIT_AMOUNT")
        start = min(period_dates(p)[0] for p in periods)
        add("deposit_agreement", "Document.АР_ДополнительноеСоглашение", "deposit-agreement/" + lease["key"] + "/" + start,
            date=start, amountMinor=deposit_amount_minor, legalScenario="explicit-fictional-deposit-addendum-preserve-current-terms")
    for period in sorted(set(periods)):
        start, end = period_dates(period)
        accrual = add("accrual", ACCRUAL, "accrual/" + lease["key"] + "/" + period,
                      startsOn=start, endsOn=end, date=end, variable=True)
        add("payment", PAYMENT, "payment/" + lease["key"] + "/" + period,
            basisId=accrual["logicalId"], basisMetadata=ACCRUAL,
            date=(dt.date.fromisoformat(end) + dt.timedelta(days=3)).isoformat(),
            numerator=1, denominator=2, deposit=False,
            allocation="native-generated-row-order-until-explicit-half-payment")
    if include_deposit:
        unit = add("deposit_unit", "Catalog.КлассификаторЕдиницИзмерения", "deposit/unit-796", lease=shared_anchor, reuseByCode="796")
        service = add("deposit_service", "Catalog.Номенклатура", "deposit/service", lease=shared_anchor, unitId=unit["logicalId"])
        add("deposit_constant", "Constant." + DEPOSIT_CONSTANT, "deposit/constant", lease=shared_anchor, serviceId=service["logicalId"])
        start, _ = period_dates(sorted(set(periods))[0])
        invoice = add("deposit_invoice", INVOICE, "deposit-invoice/" + lease["key"], date=start)
        add("payment", PAYMENT, "deposit-payment/" + lease["key"], basisId=invoice["logicalId"],
            basisMetadata=INVOICE, date=(dt.date.fromisoformat(start) + dt.timedelta(days=1)).isoformat(), numerator=1, denominator=1, deposit=True,
            allocation="full-native-deposit-invoice")
    if termination_key:
        selected = next((r for r in leases if r["key"] == termination_key), None)
        if selected is None or selected["logicalId"] == lease["logicalId"]:
            raise SeedError("SEPARATE_TERMINATION_LEASE_REQUIRED")
        end = selected["fields"]["ДатаОкончанияДоговора"]["iso"]
        add("termination", TERMINATION, "termination/" + termination_key, lease=selected, date=end)
    return {"schemaVersion": 1, "namespace": str(namespace), "rows": rows,
            "taxScenario": "explicit-fictional-no-vat-only",
            "configurationBootstrap": bootstrap,
            "productionWrites": False, "externalCalls": False,
            "terminationIncluded": bool(termination_key)}


class FinanceAdapter(base.NativeAdapter):
    def __init__(self, app, prerequisites, aliases):
        super().__init__(app, prerequisites, aliases)
        self.snapshots = {}
        self.periodic_registers = {}

    def resolve(self, value):
        if isinstance(value, dict) and value.get("kind") == "account":
            return self.account(value["code"])
        return super().resolve(value)

    def configuration_object(self, row):
        name = row["metadata"].split(".", 1)[1]
        if name not in CONFIGURATION_REGISTERS:
            raise SeedError("CONFIGURATION_REGISTER_NOT_ALLOWED")
        obj = getattr(self.app.InformationRegisters, name).CreateRecordManager()
        if name not in self.periodic_registers:
            query = self.app.NewObject("Query")
            query.Text = "SELECT TOP 0 * FROM InformationRegister." + name
            columns = query.Execute().Columns
            self.periodic_registers[name] = any(str(columns.Get(i).Name) in {"Period", "Период"} for i in range(columns.Count()))
        if self.periodic_registers[name]:
            obj.Period = self.date(row["effectiveOn"])
        dimensions = getattr(self.app.Metadata.InformationRegisters, name).Dimensions
        known = {str(dimensions.Get(i).Name) for i in range(dimensions.Count())}
        if not set(row["dimensions"]).issubset(known) or "Организация" not in row["dimensions"]:
            raise SeedError("CONFIGURATION_DIMENSION_SCOPE_INVALID")
        for field, value in row["dimensions"].items():
            setattr(obj, field, self.resolve(value))
        return obj

    def find(self, row):
        if row["operation"] == "configuration":
            obj = self.configuration_object(row)
            obj.Read()
            return obj if obj.Selected() else None
        if row["operation"] == "deposit_constant":
            value = getattr(self.app.Constants, DEPOSIT_CONSTANT).Get()
            return None if value.IsEmpty() else SimpleNamespace(value=value)
        return super().find(row)

    def required(self, key):
        if key not in self.prerequisites:
            raise SeedError("FINANCE_PREREQUISITE_REQUIRED:" + key)
        return self.resolve(self.prerequisites[key])

    def account(self, code):
        found = self.app.ChartsOfAccounts.Хозрасчетный.FindByCode(code)
        if found.IsEmpty():
            raise SeedError("NATIVE_ACCOUNT_CODE_REQUIRED:" + code)
        return found

    def date(self, value):
        return self.resolve({"kind": "date", "iso": value})

    def number(self, value):
        return base.com_number(Decimal(str(value)), 0)

    def buyer_accounts(self):
        # Exact inspected manager ABI: let the vendor fill its header/advance
        # rules with real chart refs when the empty base has no default setup.
        accounts = self.app.NewObject("Structure")
        accounts.Insert("СчетРасчетовПокупателя", self.account("62.01"))
        accounts.Insert("СчетАвансовПокупателя", self.account("62.02"))
        return accounts

    def scope(self, row):
        lease = self.ref(row["lease"]["metadata"], self.aliases.get(row["lease"]["logicalId"], row["lease"]["logicalId"]))
        obj = lease.GetObject()
        if obj is None or obj.DeletionMark or not obj.Posted:
            raise SeedError("NATIVE_POSTED_LEASE_REQUIRED")
        if str(obj.ДоговорКонтрагента.ВалютаВзаиморасчетов.Code).strip() != "643":
            raise SeedError("ONLY_APPROVED_RUB_FINANCE_SUPPORTED")
        return obj

    def bank(self, organization):
        key = "bankAccount/" + self.native_id(organization)
        if key in self.prerequisites:
            account = self.required(key)
        elif getattr(self, "bank_account_id", None):
            account = self.ref("Catalog.БанковскиеСчета", self.bank_account_id)
        else:
            raise SeedError("FINANCE_PREREQUISITE_REQUIRED:" + key)
        if self.native_id(account.Owner) != self.native_id(organization):
            raise SeedError("NATIVE_BANK_ACCOUNT_ORGANIZATION_MISMATCH")
        if str(account.ВалютаДенежныхСредств.Code).strip() != "643":
            raise SeedError("NATIVE_RUB_BANK_ACCOUNT_REQUIRED")
        return account

    def no_vat(self, table):
        if table.Count() == 0:
            raise SeedError("NATIVE_GENERATED_FINANCE_ROWS_EMPTY")
        for i in range(table.Count()):
            if Decimal(str(table.Get(i).СуммаНДС)) != 0:
                raise SeedError("ONLY_APPROVED_NO_VAT_GENERATED_LINES_SUPPORTED")

    def create(self, row):
        operation = row["operation"]
        if operation == "configuration":
            if row.get("requireExistingConfiguration"):
                raise SeedError("NATIVE_BOOK_POLICY_INITIALIZATION_REQUIRED")
            obj = self.configuration_object(row)
            for name, value in row["fields"].items():
                setattr(obj, name, self.resolve(value))
            return obj
        if operation in {"fictional_bank", "fictional_bank_account", "nomenclature_group"}:
            obj = self.manager(row["metadata"]).CreateItem()
            obj.SetNewObjectRef(self.ref(row["metadata"], row["logicalId"]))
            obj.Fill()
            if operation == "fictional_bank_account":
                obj.Owner = self.resolve(row["organization"])
                obj.Description = "Расчетный счет в рублях"
                obj.НомерСчета = row["number"]
                obj.Банк = self.ref("Catalog.Банки", self.aliases.get(row["bankId"], row["bankId"]))
                obj.ВалютаДенежныхСредств = self.required("currency/RUB")
                obj.СчетБанк = self.account("51")
                obj.Валютный = False
                obj.ВидСчета = "Расчетный"
            else:
                for name, value in row["fields"].items():
                    setattr(obj, name, self.resolve(value))
            if not obj.CheckFilling():
                raise SeedError("NATIVE_FINANCE_MASTER_CHECK_FILLING_REJECTED")
            return obj
        if operation == "deposit_constant":
            return SimpleNamespace(value=self.resolve(base.reference("Catalog.Номенклатура", row["serviceId"])))
        if operation in {"deposit_unit", "deposit_service"}:
            obj = self.manager(row["metadata"]).CreateItem()
            obj.SetNewObjectRef(self.ref(row["metadata"], row["logicalId"]))
            obj.Fill()
            if operation == "deposit_unit":
                obj.Code, obj.Description = "796", "шт"
            else:
                obj.Description = "Обеспечительный платеж"
                obj.ВидНоменклатуры = self.required("nomenclatureKind/service")
                obj.ЕдиницаИзмерения = self.resolve(base.reference("Catalog.КлассификаторЕдиницИзмерения", row["unitId"]))
                obj.Услуга = True
                obj.АР_ПостояннаяЧастьОплаты = False
                obj.АР_УслугаАренды = False
                # Actual 3.0.211 metadata removed СтавкаНДС (only deprecated
                # УдалитьСтавкаНДС remains). Use the vendor's current mapping.
                obj.ВидСтавкиНДС = self.app.Enums.ВидыСтавокНДС.ВидСтавкиДляНоменклатуры(self.app.Enums.СтавкиНДС.БезНДС)
            if not obj.CheckFilling():
                raise SeedError("NATIVE_FINANCE_MASTER_CHECK_FILLING_REJECTED")
            return obj
        basis = self.scope(row)
        obj = self.manager(row["metadata"]).CreateDocument()
        obj.SetNewObjectRef(self.ref(row["metadata"], row["logicalId"]))
        obj.Date = self.date(row["date"])
        if operation == "payment":
            if not self.app.GetFunctionalOption("ВестиУчетПоДоговорам"):
                raise SeedError("NATIVE_CONTRACT_ANALYTICS_REQUIRED")
            ref = self.ref(row["basisMetadata"], row["basisId"])
            native_basis = ref.GetObject()
            if native_basis is None or native_basis.DeletionMark or not native_basis.Posted:
                raise SeedError("POSTED_FINANCE_BASIS_REQUIRED")
            for field in ["Организация", "Контрагент", "ДоговорКонтрагента"]:
                setattr(obj, field, getattr(basis, field))
            if self.native_id(native_basis.Организация) != self.native_id(basis.Организация) or self.native_id(native_basis.ДоговорКонтрагента) != self.native_id(basis.ДоговорКонтрагента):
                raise SeedError("NATIVE_PAYMENT_BASIS_SCOPE_MISMATCH")
            obj.СчетОрганизации = self.bank(basis.Организация)
            obj.Fill(ref)  # Standard rental-specific receipt analytics.
            # Native receipt Fill uses the preselected header contract when
            # deriving its payment lines. Never allow a default same-party
            # contract from another organization to become a financial fact.
            for field in ["Организация", "Контрагент", "ДоговорКонтрагента"]:
                setattr(obj, field, getattr(basis, field))
            obj.Date = self.date(row["date"])
            # Actual vendor validator АР_ОбщиеПроцедуры lines338–346 requires
            # this DOCUMENT mode for rental payments. It is not a contract
            # flag and must not be "fixed" by rewriting the posted lease.
            obj.БезЗакрывающихДокументов = False
            obj.СчетОрганизации = self.bank(basis.Организация)
            obj.СчетБанк = self.account("51")
            if not obj.АР_ОплатаАренды:
                raise SeedError("NATIVE_RENTAL_PAYMENT_FLAG_NOT_FILLED")
            self.no_vat(obj.РасшифровкаПлатежа)
            full = Decimal(str(obj.РасшифровкаПлатежа.Total("СуммаПлатежа")))
            target = (full * row["numerator"] / row["denominator"]).quantize(Decimal(".01"), rounding=ROUND_HALF_UP)
            if target <= 0:
                raise SeedError("NATIVE_PAYMENT_AMOUNT_EMPTY")
            remaining = target
            for i in range(obj.РасшифровкаПлатежа.Count()):
                line = obj.РасшифровкаПлатежа.Get(i)
                line.ДоговорКонтрагента = basis.ДоговорКонтрагента
                if bool(line.АР_Депозит) != row["deposit"]:
                    raise SeedError("NATIVE_DEPOSIT_ANALYTICS_MISMATCH")
                amount = min(remaining, Decimal(str(line.СуммаПлатежа)))
                line.СуммаПлатежа = self.number(amount)
                line.СуммаВзаиморасчетов = self.number(amount)
                remaining -= amount
            if remaining:
                raise SeedError("NATIVE_PAYMENT_ALLOCATION_MISMATCH")
            for i in reversed(range(obj.РасшифровкаПлатежа.Count())):
                if obj.РасшифровкаПлатежа.Get(i).СуммаПлатежа == 0:
                    obj.РасшифровкаПлатежа.Delete(i)
            obj.СуммаДокумента = self.number(target)
            obj.НазначениеПлатежа = ("Обеспечительный платеж" if row["deposit"] else "Частичная оплата аренды") + " по договору " + str(basis.ДоговорКонтрагента.Номер)
            self.validate_payment_scope(obj, row, basis=basis, native_basis=native_basis)
        elif operation == "deposit_agreement":
            params = self.app.NewObject("Structure")
            params.Insert("ДоговорКонтрагента", basis.ДоговорКонтрагента)
            params.Insert("Период", self.date(row["date"]))
            # The vendor's reference Fill invokes its default TRUE cleaner.
            # A dated contract structure selects the preserve-lists/graphs path.
            obj.Fill(params)
            obj.Date = self.date(row["date"])
            obj.ДокументОснование = basis.Ref
            obj.Организация, obj.Контрагент, obj.ДоговорКонтрагента = basis.Организация, basis.Контрагент, basis.ДоговорКонтрагента
            obj.ЗаполнитьТекущимиДанными(False)
            obj.УчитыватьЗалог = True
            obj.СуммаЗалога = base.com_number(row["amountMinor"], 2)
            obj.ВалютаДепозита = self.required("currency/RUB")
            obj.СтавкаНДСЗалога = self.app.Enums.СтавкиНДС.БезНДС
        elif operation == "termination":
            obj.Fill(basis.Ref)
            # Fill intentionally defaults Date to today. The explicit dated
            # fictional scenario is restored, never inferred/backdated silently.
            obj.Date = self.date(row["date"])
            obj.ДатаОкончанияДоговора = self.date(row["date"])
            obj.ЗаполнитьТабличныеЧасти()
        else:
            params = self.app.NewObject("Structure")
            for name in ["Организация", "Контрагент", "ДоговорКонтрагента"]:
                params.Insert(name, getattr(basis, name))
            params.Insert("Дата", self.date(row["date"]))
            obj.Fill(params)
            obj.Date = self.date(row["date"])
            for name in ["Организация", "Контрагент", "ДоговорКонтрагента"]:
                setattr(obj, name, getattr(basis, name))
            obj.ВалютаДокумента = basis.ДоговорКонтрагента.ВалютаВзаиморасчетов
            obj.ДатаКурса = obj.Date
            obj.ВидПериода = self.app.Enums.ДоступныеПериодыОтчета.ПроизвольныйПериод
            obj.НачалоПериода = self.date(row.get("startsOn", row["date"]))
            obj.ОкончаниеПериода = self.date(row.get("endsOn", row["date"]))
            obj.Состав.Clear()
            if operation == "accrual":
                obj.РассчитатьПостояннуюЧастьОплаты(False)
                if row["variable"]:
                    obj.РассчитатьПеременнуюЧастьОплаты(False)
                self.manager(ACCRUAL).ЗаполнитьСчетаУчетаРасчетов(obj, self.buyer_accounts())
                self.manager(ACCRUAL).ЗаполнитьСчетаУчетаВТабЧасти(obj)
            else:
                obj.ВидОперации = self.app.Enums.АР_ВидыОперацийСчетНаАренду.ОплатаДепозита
                # The native invoice checks printable bank requisites even
                # when only one bank account exists. Fill does not choose a
                # newly seeded account unless it is the organization's default.
                # Select our confirmed same-organization RUB account explicitly.
                obj.СчетОрганизации = self.bank(basis.Организация)
                if getattr(self.app.Constants, DEPOSIT_CONSTANT).Get().IsEmpty():
                    raise SeedError("NATIVE_DEPOSIT_SERVICE_CONSTANT_REQUIRED")
                obj.ЗаполнитьСтрокиДепозит(com_undefined())
            self.no_vat(obj.Состав)
            if obj.Состав.Total("Сумма") <= 0:
                raise SeedError("NATIVE_FINANCE_AMOUNT_EMPTY")
        obj.Комментарий = "Аренда / " + row["logicalId"]
        if not obj.CheckFilling():
            raise SeedError("NATIVE_FINANCE_CHECK_FILLING_REJECTED")
        return obj

    def validate_payment_scope(self, obj, row, *, basis=None, native_basis=None):
        if basis is None:
            basis = self.scope(row)
        expected_org = self.native_id(basis.Организация)
        expected_contract = self.native_id(basis.ДоговорКонтрагента)
        if any(self.native_id(getattr(obj, field)) != self.native_id(getattr(basis, field)) for field in ["Организация", "Контрагент", "ДоговорКонтрагента"]):
            raise SeedError("NATIVE_PAYMENT_HEADER_SCOPE_MISMATCH")
        if self.native_id(obj.СчетОрганизации.Owner) != expected_org:
            raise SeedError("NATIVE_PAYMENT_BANK_SCOPE_MISMATCH")
        if native_basis is None:
            native_basis = self.ref(row["basisMetadata"], self.aliases.get(row["basisId"], row["basisId"])).GetObject()
        if native_basis is None or not native_basis.Posted or self.native_id(native_basis.Организация) != expected_org or self.native_id(native_basis.ДоговорКонтрагента) != expected_contract:
            raise SeedError("NATIVE_PAYMENT_BASIS_SCOPE_MISMATCH")
        allowed = {(self.native_id(native_basis.Состав.Get(i).ОбъектАренды), self.native_id(native_basis.Состав.Get(i).Номенклатура)) for i in range(native_basis.Состав.Count())}
        if obj.РасшифровкаПлатежа.Count() == 0:
            raise SeedError("NATIVE_PAYMENT_ALLOCATION_MISMATCH")
        for index in range(obj.РасшифровкаПлатежа.Count()):
            line = obj.РасшифровкаПлатежа.Get(index)
            if self.native_id(line.ДоговорКонтрагента) != expected_contract or bool(line.АР_Депозит) != row["deposit"]:
                raise SeedError("NATIVE_PAYMENT_LINE_SCOPE_MISMATCH")
            if row["deposit"]:
                if not line.АР_ОбъектАренды.IsEmpty() or not line.АР_УслугаАренды.IsEmpty():
                    raise SeedError("NATIVE_DEPOSIT_ANALYTICS_MISMATCH")
            elif (self.native_id(line.АР_ОбъектАренды), self.native_id(line.АР_УслугаАренды)) not in allowed:
                raise SeedError("NATIVE_PAYMENT_LINE_SCOPE_MISMATCH")

    def write(self, obj, row):
        if row["operation"] == "payment":
            self.validate_payment_scope(obj, row)
        if row["operation"] == "configuration":
            if self.find(row) is not None:
                raise SeedError("NATIVE_CONFIGURATION_CHANGED_BEFORE_WRITE")
            obj.Write()
        elif row["operation"] == "deposit_constant":
            current = getattr(self.app.Constants, DEPOSIT_CONSTANT).Get()
            if not current.IsEmpty():
                raise SeedError("NATIVE_CONSTANT_CHANGED_BEFORE_WRITE")
            getattr(self.app.Constants, DEPOSIT_CONSTANT).Set(obj.value)
        elif row["metadata"].startswith("Catalog."):
            obj.Write()
        else:
            obj.Write(self.app.DocumentWriteMode.Posting)

    def write_verified(self, obj, row):
        """Publish no native financial fact before its complete readback passes."""
        self.app.BeginTransaction()
        try:
            self.write(obj, row)
            actual = self.find(row)
            if actual is None:
                raise SeedError("NATIVE_FINANCE_READBACK_MISSING")
            proof = self.readback(actual, row)
            self.app.CommitTransaction()
            return proof
        except Exception:
            # A lost commit return remains an unknown outcome in the durable
            # caller journal; rollback success is never guessed or fabricated.
            try:
                self.app.RollbackTransaction()
            except Exception:
                pass
            raise

    def readback(self, obj, row):
        if row["operation"] == "configuration":
            for field, value in {**row["dimensions"], **row["fields"]}.items():
                if str(self.app.XMLString(getattr(obj, field))) != str(self.app.XMLString(self.resolve(value))):
                    raise SeedError("NATIVE_CONFIGURATION_VALUE_CONFLICT:" + field)
            name = row["metadata"].split(".", 1)[1]
            meta = getattr(self.app.Metadata.InformationRegisters, name)
            snapshot = {}
            for collection_name in ["Dimensions", "Resources", "Attributes"]:
                collection = getattr(meta, collection_name)
                for i in range(collection.Count()):
                    field = str(collection.Get(i).Name)
                    snapshot[field] = str(self.app.XMLString(getattr(obj, field)))
            if self.periodic_registers[name]:
                snapshot["Period"] = str(self.app.XMLString(obj.Period))
            return {"metadata": row["metadata"], "nativeId": row["logicalId"], "values": snapshot, "normalConfigurationRecord": True}
        if row["operation"] == "deposit_constant":
            expected = self.resolve(base.reference("Catalog.Номенклатура", row["serviceId"]))
            if self.native_id(obj.value) != self.native_id(expected):
                raise SeedError("NATIVE_DEPOSIT_CONSTANT_CONFLICT")
            return {"metadata": row["metadata"], "nativeId": self.native_id(obj.value), "valueVerified": True}
        if row["metadata"].startswith("Catalog."):
            if obj.DeletionMark:
                raise SeedError("NATIVE_FINANCE_MASTER_DELETED")
            if row["operation"] == "fictional_bank_account":
                if str(obj.НомерСчета) != row["number"] or self.native_id(obj.Owner) != self.native_id(self.resolve(row["organization"])) or self.native_id(obj.Банк) != self.aliases.get(row["bankId"], row["bankId"]) or str(obj.ВалютаДенежныхСредств.Code).strip() != "643" or str(obj.СчетБанк.Code).strip() != "51":
                    raise SeedError("NATIVE_FICTIONAL_BANK_ACCOUNT_CONFLICT")
                self.bank_account_id = self.native_id(obj.Ref)
            elif row["operation"] in {"fictional_bank", "nomenclature_group"}:
                for field, value in row["fields"].items():
                    if str(self.app.XMLString(getattr(obj, field))) != str(self.app.XMLString(self.resolve(value))):
                        raise SeedError("NATIVE_FINANCE_MASTER_VALUE_CONFLICT:" + field)
            elif row["operation"] == "deposit_unit":
                if str(obj.Code).strip() != "796":
                    raise SeedError("NATIVE_DEPOSIT_UNIT_CONFLICT")
            else:
                expected_unit = self.resolve(base.reference("Catalog.КлассификаторЕдиницИзмерения", row["unitId"]))
                expected_vat_kind = self.app.Enums.ВидыСтавокНДС.ВидСтавкиДляНоменклатуры(self.app.Enums.СтавкиНДС.БезНДС)
                if obj.Description != "Обеспечительный платеж" or not obj.Услуга or self.native_id(obj.ЕдиницаИзмерения) != self.native_id(expected_unit) or self.app.XMLString(obj.ВидСтавкиНДС) != self.app.XMLString(expected_vat_kind):
                    raise SeedError("NATIVE_DEPOSIT_SERVICE_CONFLICT")
            return {"metadata": row["metadata"], "nativeId": self.native_id(obj.Ref), "code": str(obj.Code), "description": str(obj.Description)}
        if obj.DeletionMark or not obj.Posted:
            raise SeedError("NATIVE_FINANCE_DOCUMENT_NOT_POSTED")
        basis = self.scope(row)
        if self.native_id(obj.Организация) != self.native_id(basis.Организация) or self.native_id(obj.ДоговорКонтрагента) != self.native_id(basis.ДоговорКонтрагента):
            raise SeedError("NATIVE_FINANCE_SCOPE_MISMATCH")
        if (obj.Date.year, obj.Date.month, obj.Date.day) != tuple(map(int, row["date"].split("-"))):
            raise SeedError("NATIVE_FINANCE_DATE_MISMATCH")
        if obj.Комментарий != "Аренда / " + row["logicalId"]:
            raise SeedError("NATIVE_FINANCE_IDENTITY_MARKER_MISMATCH")
        result = {"nativeId": self.native_id(obj.Ref), "metadata": row["metadata"], "date": row["date"],
                  "posted": True, "organizationId": self.native_id(obj.Организация),
                  "contractId": self.native_id(obj.ДоговорКонтрагента), "number": str(obj.Number), "movements": []}
        if row["operation"] == "deposit_agreement":
            if not obj.УчитыватьЗалог or money(obj.СуммаЗалога) != money(Decimal(row["amountMinor"]).scaleb(-2)) or str(obj.ВалютаДепозита.Code).strip() != "643" or self.native_id(obj.ДокументОснование) != self.native_id(basis.Ref):
                raise SeedError("NATIVE_DEPOSIT_AGREEMENT_MISMATCH")
            result["depositAmount"] = money(obj.СуммаЗалога)
            result["legalScenario"] = row["legalScenario"]
            return result
        if row["operation"] != "termination":
            result["documentAmount"] = money(obj.СуммаДокумента)
        query = self.app.NewObject("Query")
        if row["operation"] == "termination":
            query.Text = "SELECT COUNT(*) AS Quantity FROM InformationRegister.АР_СтатусыОбъектовАренды WHERE Регистратор = &Recorder AND Активность"
            query.SetParameter("Recorder", obj.Ref)
            rows = query.Execute().Select(); rows.Next()
            result["nativeStatusRows"] = int(rows.Quantity)
            if not result["nativeStatusRows"]:
                raise SeedError("NATIVE_TERMINATION_STATUS_ROWS_EMPTY")
            return result
        if row["operation"] == "deposit_invoice":
            if self.native_id(obj.СчетОрганизации) != self.native_id(self.bank(obj.Организация)):
                raise SeedError("NATIVE_DEPOSIT_INVOICE_BANK_SCOPE_MISMATCH")
            return result  # An invoice is a document, not a debt/payment fact.
        query.Text = "SELECT НомерСтроки AS LineNumber, ВидДвижения AS MovementType, Сумма AS Amount, Депозит AS Deposit, Организация AS Organization, ДоговорКонтрагента AS Contract FROM AccumulationRegister.АР_ВзаиморасчетыПоАренде WHERE Регистратор = &Recorder AND Активность ORDER BY НомерСтроки"
        query.SetParameter("Recorder", obj.Ref)
        rows = query.Execute().Select()
        receipt_type = self.app.XMLString(self.app.AccumulationRecordType.Receipt)
        signed = Decimal(0)
        while rows.Next():
            if self.native_id(rows.Organization) != result["organizationId"] or self.native_id(rows.Contract) != result["contractId"]:
                raise SeedError("NATIVE_MOVEMENT_SCOPE_MISMATCH")
            amount = Decimal(str(rows.Amount))
            sign = 1 if self.app.XMLString(rows.MovementType) == receipt_type else -1
            signed += amount * sign
            result["movements"].append({"line": int(rows.LineNumber), "amount": money(amount), "sign": sign, "deposit": bool(rows.Deposit)})
        if not result["movements"]:
            raise SeedError("NATIVE_RENTAL_MOVEMENTS_EMPTY")
        if row["operation"] == "payment" and any(m["deposit"] != row["deposit"] for m in result["movements"]):
            raise SeedError("NATIVE_DEPOSIT_MOVEMENT_MISMATCH")
        if row["operation"] == "payment":
            self.validate_payment_scope(obj, row, basis=basis)
            if obj.БезЗакрывающихДокументов:
                raise SeedError("NATIVE_RENTAL_PAYMENT_SETTLEMENT_MODE_MISMATCH")
            result["settlementMode"] = "acts_and_invoices"
        expected_sign = 1 if row["operation"] == "accrual" else -1
        if money(signed) != money(Decimal(result["documentAmount"]) * expected_sign):
            raise SeedError("NATIVE_SIGNED_MOVEMENT_AMOUNT_MISMATCH")
        result["signedAmount"] = money(signed)
        query.Text = "SELECT COUNT(*) AS Quantity FROM AccountingRegister.Хозрасчетный WHERE Регистратор = &Recorder AND Активность"
        rows = query.Execute().Select(); rows.Next()
        result["accountingRows"] = int(rows.Quantity)
        if result["accountingRows"] == 0:
            raise SeedError("NATIVE_ACCOUNTING_MOVEMENTS_EMPTY")
        return result


def require_complete_native_parent(seed, plan, parent, identity):
    """A lease key can select only facts from this exact completed native seed."""
    if parent.get("namespace") != plan["namespace"] or parent.get("baseIdentityHash") != digest(identity):
        raise SeedError("NATIVE_SEED_SCOPE_MISMATCH")
    entries = parent.get("entries", {})
    for row in seed["rows"]:
        entry = entries.get(row["key"], {})
        if entry.get("status") not in {"created", "preserved"} or entry.get("definitionHash") != digest(row) or not entry.get("nativeId"):
            raise SeedError("COMPLETE_CONFIRMED_NATIVE_PARENT_REQUIRED:" + row["key"])
    for row in plan["rows"]:
        lease = row["lease"]
        saved = entries.get(lease["key"], {})
        if saved.get("definitionHash") != digest(lease) or saved.get("status") not in {"created", "preserved"} or saved.get("metadata") != lease["metadata"]:
            raise SeedError("CONFIRMED_MANIFEST_LEASE_REQUIRED:" + lease["key"])


def carry_selected_checkpoint(plan, adapter, journal, previous):
    """Copy a verified intersection; never erase or transfer unresolved writes."""
    if previous.get("namespace") != journal.data["namespace"] or previous.get("baseIdentityHash") != journal.data["baseIdentityHash"]:
        raise SeedError("CARRY_CHECKPOINT_SCOPE_MISMATCH")
    if journal.data["entries"]:
        raise SeedError("CARRY_DESTINATION_NOT_EMPTY")
    rows = {r["key"]: r for r in plan["rows"]}
    carried, excluded = {}, []
    for key, entry in previous["entries"].items():
        if entry.get("status") not in {"created", "preserved"}:
            raise SeedError("CARRY_UNCONFIRMED_RECORD:" + key)
        if not entry.get("snapshot") or entry.get("snapshotHash") != digest(entry["snapshot"]) or entry.get("nativeId") != entry["snapshot"].get("nativeId"):
            raise SeedError("CARRY_NATIVE_PROOF_INVALID:" + key)
        row = rows.get(key)
        if row is None:
            excluded.append({"key": key, "nativeId": entry["nativeId"], "definitionHash": entry["definitionHash"], "snapshotHash": entry["snapshotHash"], "reason": "confirmed_record_outside_selected_plan_preserved_in_previous_checkpoint"})
            continue
        if entry.get("definitionHash") != digest(row):
            raise SeedError("CARRY_CHANGED_CREATED_RECORD:" + key)
        carried[key] = copy.deepcopy(entry)
    # Make the original evidence durable beside the new checkpoint. It is
    # immutable and contains excluded records; the old journal is never edited.
    source_path = journal.filename.with_name("carry-source.private.json")
    if source_path.exists() and digest(json.loads(source_path.read_text("utf-8"))) != digest(previous):
        raise SeedError("IMMUTABLE_CARRY_SOURCE_DIFFERS")
    save_json(source_path, previous)
    for key, entry in carried.items(): adapter.aliases[rows[key]["logicalId"]] = entry["nativeId"]
    journal.data["entries"] = carried
    journal.data["carry"] = {"previousCheckpointHash": digest(previous), "preservedEntries": len(carried), "excludedConfirmedEntries": excluded, "previousCheckpointCopy": source_path.name}
    save_json(journal.filename, journal.data)
    return journal.data["carry"]


def execute(plan, adapter, journal, *, max_new=None):
    created = preserved = 0
    for row in plan["rows"]:
        key, definition = row["key"], digest(row)
        saved = journal.data["entries"].get(key)
        if saved and saved["definitionHash"] != definition:
            raise SeedError("FINANCE_CHECKPOINT_CONTENT_CONFLICT")
        existing = adapter.find(row)
        if existing is not None:
            if not saved and not row.get("reuseByCode") and not row.get("reuseMatchingConfiguration"):
                raise SeedError("UNOWNED_NATIVE_FINANCE_GUID_EXISTS")
            proof = adapter.readback(existing, row)
            if saved and saved.get("snapshotHash") and saved["snapshotHash"] != digest(proof):
                raise SeedError("NATIVE_FINANCE_CONTENT_CHANGED")
            adapter.aliases[row["logicalId"]] = proof["nativeId"]
            journal.update(key, definitionHash=definition, status="preserved", nativeId=proof["nativeId"], snapshot=proof, snapshotHash=digest(proof))
            preserved += 1
            continue
        if saved and saved["status"] in {"created", "preserved"}:
            raise SeedError("CONFIRMED_FINANCE_DOCUMENT_MISSING")
        if saved and saved["status"] in {"write_intent", "write_outcome_unknown"}:
            raise SeedError("UNRESOLVED_NATIVE_FINANCE_WRITE_OUTCOME")
        if max_new is not None and created >= max_new:
            break
        journal.update(key, definitionHash=definition, status="prepare", nativeId=row["logicalId"], metadata=row["metadata"])
        try:
            obj = adapter.create(row)
        except Exception as error:
            # CheckFilling(False) reports its actionable reason through the
            # SAME session's user messages before a Write is ever attempted.
            failures = list(journal.data["entries"][key].get("prepareFailures", []))
            details = adapter.write_diagnostics() if hasattr(adapter, "write_diagnostics") else {}
            failures.append({"exceptionType": type(error).__name__, "nativeDiagnostic": base.native_diagnostic(error), "phase": "prepare_native_finance", **details})
            journal.update(key, status="prepare_failed", prepareFailures=failures)
            raise
        journal.update(key, status="write_intent")
        try:
            if hasattr(adapter, "write_verified"):
                proof = adapter.write_verified(obj, row)
            else:
                adapter.write(obj, row)
                actual = adapter.find(row)
                if actual is None:
                    raise SeedError("NATIVE_FINANCE_READBACK_MISSING")
                proof = adapter.readback(actual, row)
        except Exception as error:
            failures = list(journal.data["entries"][key].get("writeFailures", []))
            details = adapter.write_diagnostics() if hasattr(adapter, "write_diagnostics") else {}
            failures.append({"exceptionType": type(error).__name__, "nativeDiagnostic": base.native_diagnostic(error), "phase": "write_native_finance", **details})
            journal.update(key, status="write_outcome_unknown", writeFailures=failures)
            raise SeedError("NATIVE_FINANCE_WRITE_OUTCOME_UNKNOWN") from None
        adapter.aliases[row["logicalId"]] = proof["nativeId"]
        journal.update(key, status="created", nativeId=proof["nativeId"], snapshot=proof, snapshotHash=digest(proof))
        created += 1
    complete = created + preserved == len(plan["rows"])
    return {"created": created, "preserved": preserved, "complete": complete,
            "nativeBusinessProof": complete and any(e.get("snapshot", {}).get("posted") for e in journal.data["entries"].values()), "allRequirementsPassed": False, "productionWrites": False, "externalCalls": False}


def inspect_prerequisites(app):
    result = {"configuration": {"name": str(app.Metadata.Name), "vendor": str(app.Metadata.Vendor), "version": str(app.Metadata.Version)}, "objects": {}}
    selected = [("InformationRegisters", name) for name in ["УчетнаяПолитика", "СчетаУчетаНоменклатуры", "СчетаУчетаРасчетовСКонтрагентами", "НастройкиСистемыНалогообложения", "НастройкиУчетаУСН", "НастройкиУчетаНДС", "НастройкиРасчетаНДС"]]
    selected += [("Catalogs", name) for name in ["Банки", "БанковскиеСчета", "НоменклатурныеГруппы", "СтатьиДвиженияДенежныхСредств"]]
    for kind, name in selected:
        item = getattr(app.Metadata, kind).Find(name)
        if item is None:
            result["objects"][kind + "." + name] = None
            continue
        fields = []
        for collection_name in (["Dimensions", "Resources", "Attributes"] if kind == "InformationRegisters" else ["Attributes"]):
            collection = getattr(item, collection_name)
            for i in range(collection.Count()):
                field = collection.Get(i)
                fields.append({"kind": collection_name, "name": str(field.Name), "type": str(app.String(field.Type))})
        result["objects"][kind + "." + name] = fields
    result["accountsByCode"] = {}
    for code in ["51", "62.01", "62.02", "90.01.1", "90.02.1", "90.03"]:
        ref = app.ChartsOfAccounts.Хозрасчетный.FindByCode(code)
        result["accountsByCode"][code] = None if ref.IsEmpty() else {"nativeId": str(app.String(ref.UUID())), "description": str(ref.Description)}
    result["enums"] = {}
    for name in ["СистемыНалогообложения", "ОбъектыНалогообложенияПоУСН", "ВариантыРасчетаНДС", "СпособыОценки", "СпособыОценкиТоваровВРознице", "ПорядокСписанияРасходовНаСебестоимостьУслуг", "ВариантыУчетаОтложенногоНалога", "АлгоритмыПериодаАмортизации", "СпособыУчетаНДС"]:
        obj = app.Metadata.Enums.Find(name)
        result["enums"][name] = None if obj is None else [str(obj.EnumValues.Get(i).Name) for i in range(obj.EnumValues.Count())]
    return result


def resolve_finance_prerequisites(app, seed, approved):
    """Resolve the already installed RUB, never manufacture a currency GUID."""
    values = {**seed.get("prerequisiteRefs", {}), **approved.get("values", {})}
    currency = app.Catalogs.Валюты.FindByCode("643")
    if currency.IsEmpty() or str(currency.Code).strip() != "643":
        raise SeedError("EXISTING_RUB_CURRENCY_643_REQUIRED")
    currency_id = str(uuid.UUID(str(app.String(currency.UUID()))))
    actual = base.reference("Catalog.Валюты", currency_id)
    if "currency/RUB" in values and values["currency/RUB"] != actual:
        raise SeedError("APPROVED_RUB_REFERENCE_CONFLICT")
    values["currency/RUB"] = actual
    for key in seed.get("prerequisiteRefs", {}):
        if key.startswith("organization/"):
            tax_key = "taxRate/" + key.split("/", 1)[1]
            rate = base.enumeration("СтавкиНДС", "БезНДС")
            if tax_key in values and values[tax_key] != rate:
                raise SeedError("APPROVED_FICTIONAL_NO_VAT_RATE_CONFLICT")
            values[tax_key] = rate
    return values, {"currencyCode": "643", "currencyNativeId": currency_id, "taxScenario": "explicit-fictional-no-vat-only", "businessWrites": 0}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--native-seed", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--period", action="append")
    parser.add_argument("--lease-key", help="Exact key of a posted lease from the same completed native seed")
    parser.add_argument("--without-deposit", action="store_true")
    parser.add_argument("--termination-lease-key")
    parser.add_argument("--prerequisites", type=Path)
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--inspect-prerequisites", action="store_true")
    parser.add_argument("--copy-root", type=Path)
    parser.add_argument("--mode", choices=["attach", "batch"], default="attach")
    parser.add_argument("--max-new", type=int)
    parser.add_argument("--bootstrap-fictional-settings", action="store_true", help="Journal normal settings only for the seed-owned fictional organization")
    parser.add_argument("--deposit-amount-minor", type=int, help="Explicit fictional RUB deposit, set by a NEW normal addendum effective at the first selected month")
    parser.add_argument("--carry-from", type=Path, help="Preserve confirmed entries from an immutable previous checkpoint; changed confirmed definitions are refused")
    args = parser.parse_args()
    if args.max_new is not None and args.max_new < 0:
        parser.error("max-new must be nonnegative")
    seed = json.loads((args.native_seed / "execution-plan.json").read_text(encoding="utf-8"))
    plan = build_plan(seed, args.period or ["2026-10"], include_deposit=not args.without_deposit, termination_key=args.termination_lease_key, bootstrap=args.bootstrap_fictional_settings, deposit_amount_minor=args.deposit_amount_minor, lease_key=args.lease_key)
    args.output.mkdir(parents=True, exist_ok=True)
    path = args.output / "execution-plan.json"
    if path.exists() and digest(json.loads(path.read_text(encoding="utf-8"))) != digest(plan):
        raise SeedError("IMMUTABLE_FINANCE_PLAN_DIFFERS")
    save_json(path, plan)
    if not args.apply and not args.inspect_prerequisites:
        print(json.dumps({"status": "dry_run", "rows": len(plan["rows"]), "planHash": digest(plan), "nativeCalls": 0}))
        return
    if not args.copy_root:
        raise SeedError("EXPLICIT_RENTAL_COPY_REQUIRED")
    sys.path.insert(0, str(ROOT / "integrations/one-c"))
    from native_connection import normalize_infobase_identity, connect_native
    connection = os.environ.get("ONE_C_CONNECTION_STRING", "")
    identity = normalize_infobase_identity(connection)
    expected = ntpath.normcase(ntpath.normpath(str(args.copy_root.resolve())))
    if identity != ("file", expected) or ntpath.basename(expected) != "rental-copy" or ".local" not in Path(expected).parts:
        raise SeedError("ONLY_EXPLICIT_RENTAL_COPY_ALLOWED")
    approved = json.loads(args.prerequisites.read_text(encoding="utf-8")) if args.prerequisites else {}
    if args.apply and not approved.get("approvedNoVatFictionalScenario"):
        raise SeedError("EXPLICIT_FICTIONAL_TAX_SCENARIO_REQUIRED")
    parent = json.loads((args.native_seed / "checkpoint.json").read_text(encoding="utf-8"))
    if parent["namespace"] != plan["namespace"] or parent["baseIdentityHash"] != digest(identity):
        raise SeedError("NATIVE_SEED_SCOPE_MISMATCH")
    if args.lease_key is not None:
        require_complete_native_parent(seed, plan, parent, identity)
    aliases = {row["logicalId"]: parent["entries"][row["key"]]["nativeId"] for row in seed["rows"]
               if row["key"] in parent["entries"] and parent["entries"][row["key"]].get("status") in {"created", "preserved"}}
    for row in plan["rows"]:
        if row.get("organization") and row["organization"]["logicalId"] not in aliases:
            raise SeedError("CONFIRMED_SEED_OWNED_ORGANIZATION_REQUIRED")
    journal = base.Journal(args.output / "checkpoint.json", plan["namespace"], identity)
    aliases.update({row["logicalId"]: journal.data["entries"][row["key"]]["nativeId"] for row in plan["rows"]
                    if row["key"] in journal.data["entries"] and journal.data["entries"][row["key"]].get("status") in {"created", "preserved"}})
    handle = connect_native(connection, args.mode)
    try:
        app = handle.application
        if str(app.Metadata.Name) != "АрендаИУправлениеНедвижимостью" or str(app.Metadata.Vendor) != 'Фирма "ЭЛИАС"' or str(app.Metadata.Version) != "3.0.211.21/3.3.3.354":
            raise SeedError("EXACT_RENTAL_CONFIGURATION_REQUIRED")
        if args.inspect_prerequisites:
            save_json(args.output / "prerequisite-metadata.private.json", inspect_prerequisites(app))
            print(json.dumps({"status": "inspected", "businessWrites": 0}))
            return
        prerequisites, resolved = resolve_finance_prerequisites(app, seed, approved)
        save_json(args.output / "prerequisite-resolution.private.json", resolved)
        adapter = FinanceAdapter(app, prerequisites, aliases)
        if args.lease_key is not None:
            # The seed journal stores identities/definitions, not a posting
            # snapshot. Re-read every actual selected lease before settings or
            # document writes; never infer posting from the checkpoint alone.
            checked = set()
            for row in plan["rows"]:
                if row["lease"]["logicalId"] not in checked:
                    adapter.scope(row)
                    checked.add(row["lease"]["logicalId"])
        if args.carry_from:
            previous = json.loads(args.carry_from.read_text(encoding="utf-8"))
            carry_selected_checkpoint(plan, adapter, journal, previous)
        result = execute(plan, adapter, journal, max_new=args.max_new)
        save_json(args.output / "result.json", result)
        print(json.dumps(result))
    except Exception as error:
        code = str(error) if isinstance(error, SeedError) else type(error).__name__
        diagnostic = re.sub(r'(?i)\b(Pwd|Password|Token|Secret|Usr)\s*=\s*("(?:[^"]|"")*"|[^;\s]+)', r'\1=<redacted>', str(error))
        save_json(args.output / "failure.private.json", {"code": code, "nativeDiagnostic": diagnostic[:5000], "nativeRuntimePassClaimed": False})
        raise
    finally:
        handle.close()


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(json.dumps({"status": "failed", "code": str(error) if isinstance(error, SeedError) else type(error).__name__, "nativeRuntimePassClaimed": False}))
        raise SystemExit(1)
