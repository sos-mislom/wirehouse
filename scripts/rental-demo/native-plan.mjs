import { uuidV5 } from "./identity.mjs";
import { validateRentalDataset } from "./validate.mjs";

const nativeRef = (metadata, logicalId) => ({
  kind: "reference",
  metadata,
  logicalId,
});
const prerequisite = (key) => ({ kind: "resolved_prerequisite", key });
const enumValue = (metadata, name) => ({ kind: "enumeration", metadata, name });
const decimal = (value, scale = 0) => ({
  kind: "decimal",
  integer: value,
  scale,
});

/** Actual ЭЛИАС metadata names; execution belongs to the single native owner. */
export function createNativeSeedPlan(dataset) {
  validateRentalDataset(dataset);
  const r = dataset.records;
  const identity = (key) => uuidV5(dataset.namespace, `native/${key}`);
  const rows = [];
  const row = (metadata, key, description, fields, options = {}) => {
    const item = {
      metadata,
      key,
      logicalId: identity(key),
      description,
      fields,
      method: "CreateItem",
      ...options,
    };
    rows.push(item);
    return nativeRef(metadata, item.logicalId);
  };
  const organizationRefs = new Map(
    r.organizations.map((o) => [o.id, prerequisite(`organization/${o.id}`)]),
  );
  const tenantRefs = new Map(
    r.tenants.map((t) => [t.id, prerequisite(`counterparty/${t.id}`)]),
  );
  const typeBuilding = row(
    "Catalog.АР_ТипыОбъектовАренды",
    "type-building",
    "Здание",
    {
      КатегорияОбъекта: enumValue(
        "Enum.АР_КатегорииОбъектовНедвижимости",
        "Здание",
      ),
    },
  );
  const typeUnit = row(
    "Catalog.АР_ТипыОбъектовАренды",
    "type-unit",
    "Помещение",
    {
      КатегорияОбъекта: enumValue(
        "Enum.АР_КатегорииОбъектовНедвижимости",
        "Помещение",
      ),
    },
  );
  const accrualMethod = row(
    "Catalog.АР_СпособыНачисленияАренднойПлаты",
    "monthly-area-rent",
    "Ежемесячно за квадратный метр",
    {
      Валюта: prerequisite("currency/RUB"),
      ЕдиницаИзмерения: prerequisite("unit/055"),
      ПериодНачисления: enumValue("Enum.Периодичность", "Месяц"),
      ВариантРасчета: enumValue(
        "Enum.АР_ВариантыРасчета",
        "ПоСтавкеЗаЕдиницуПлощади",
      ),
    },
  );
  const baseRentService = row(
    "Catalog.Номенклатура",
    "service-rent",
    "Арендная плата",
    {
      ВидНоменклатуры: prerequisite("nomenclatureKind/service"),
      ЕдиницаИзмерения: prerequisite("unit/055"),
      Услуга: true,
      АР_ПостояннаяЧастьОплаты: true,
      АР_УслугаАренды: true,
    },
  );
  const propertyRefs = new Map(),
    floorRefs = new Map(),
    unitRefs = new Map();
  for (const property of r.properties) {
    const structureRoot = row(
      "Catalog.АР_ЗданияИЭтажи",
      `structure/${property.key}`,
      property.name,
      {
        ОбщаяПлощадь: decimal(property.totalArea),
        ПолезнаяПлощадь: decimal(property.rentableArea),
      },
      { method: "CreateFolder" },
    );
    propertyRefs.set(
      property.id,
      row(
        "Catalog.АР_ОбъектыАренды",
        `property/${property.key}`,
        property.name,
        {
          ТипОбъекта: typeBuilding,
          ЕдиницаИзмерения: prerequisite("unit/055"),
          ЗначениеХарактеристики: decimal(property.totalArea),
          ЗданиеИЭтаж: structureRoot,
          НеКонтролироватьЗанятость: false,
          НеКонтролироватьПлощадь: false,
        },
      ),
    );
    for (const building of r.buildings.filter(
      (b) => b.propertyId === property.id,
    )) {
      const buildingRef = row(
        "Catalog.АР_ЗданияИЭтажи",
        `structure/${building.key}`,
        building.name,
        { Родитель: structureRoot },
        { method: "CreateFolder" },
      );
      for (const floor of r.floors.filter(
        (f) =>
          f.buildingId === building.id ||
          r.entrances.some(
            (e) => e.id === f.entranceId && e.buildingId === building.id,
          ),
      ))
        floorRefs.set(
          floor.id,
          row(
            "Catalog.АР_ЗданияИЭтажи",
            `structure/${floor.key}`,
            `Этаж ${floor.number}`,
            { Родитель: buildingRef },
          ),
        );
    }
  }
  for (const unit of r.units)
    unitRefs.set(
      unit.id,
      row(
        "Catalog.АР_ОбъектыАренды",
        `unit/${unit.key}`,
        `Помещение ${unit.number}`,
        {
          Родитель: propertyRefs.get(unit.propertyId),
          ТипОбъекта: typeUnit,
          ЕдиницаИзмерения: prerequisite("unit/055"),
          ЗначениеХарактеристики: decimal(unit.area),
          ЗданиеИЭтаж: floorRefs.get(unit.floorId),
          Этаж: decimal(unit.floor),
          НомерОбъекта: unit.number,
          НеКонтролироватьЗанятость: false,
          НеКонтролироватьПлощадь: false,
        },
      ),
    );
  const leaseRefs = new Map(),
    rentalDocumentRefs = new Map();
  for (const lease of r.leases.filter((l) => l.accountingMaster === "one_c")) {
    const contract = row(
      "Catalog.ДоговорыКонтрагентов",
      `contract/${lease.key}`,
      `Договор ${lease.contractNumber}`,
      {
        Владелец: tenantRefs.get(lease.tenantId),
        Организация: organizationRefs.get(lease.organizationId),
        ВалютаВзаиморасчетов: prerequisite("currency/RUB"),
        ВидДоговора: prerequisite("contractKind/customer"),
        АР_АрендныйДоговор: true,
        АР_ВестиВзаиморасчетыПоПериодам: true,
        АР_Периодичность: enumValue("Enum.Периодичность", "Месяц"),
        АР_ВестиВзаиморасчетыПоОбъектам: false,
        АР_ВестиВзаиморасчетыПоУслугам: false,
      },
      {
        requiredDefaults: [
          "ПризнакАгента",
          "СпособЗаполненияСтавкиНДС",
          "СпособВыставленияДокументов",
          "ТипПроцентнойСтавки",
          "ВидДнейСрокаОплаты",
        ],
        initializeWithFill: true,
      },
    );
    leaseRefs.set(lease.id, contract);
    const unit = r.units.find((u) => u.id === lease.unitId);
    rentalDocumentRefs.set(
      lease.id,
      row(
        "Document.АР_ЗаключениеДоговораАренды",
        `rental-document/${lease.key}`,
        lease.contractNumber,
        {
          Дата: { kind: "date", iso: lease.startDate },
          Организация: organizationRefs.get(lease.organizationId),
          Контрагент: tenantRefs.get(lease.tenantId),
          ДоговорКонтрагента: contract,
          ДатаЗаключенияДоговора: { kind: "date", iso: lease.startDate },
          ДатаОкончанияДоговора: { kind: "date", iso: lease.endDate },
          ИспользоватьСпециальныйКурсВалюты: false,
          УчитыватьЗалог: false,
          ДетализацияСроковОплаты: enumValue(
            "Enum.АР_ДетализацииСроковОплаты",
            "ОбщиеУсловия",
          ),
        },
        {
          method: "CreateDocument",
          initializeWithFill: true,
          writeMode: "Posting",
          targetHistory: lease.stage,
          tabularSections: {
            ПостояннаяЧастьАренднойПлаты: [
              {
                ОбъектАренды: unitRefs.get(unit.id),
                Услуга: baseRentService,
                Количество: decimal(unit.area),
                СпособНачисления: accrualMethod,
                Ставка: decimal(lease.ratePerSqmMinor, 2),
                ДатаНачалаСрокаАренды: { kind: "date", iso: lease.startDate },
                ДатаОкончанияСрокаАренды: { kind: "date", iso: lease.endDate },
                СтавкаНДС: prerequisite(`taxRate/${lease.organizationId}`),
              },
            ],
          },
          requiredDefaults: ["СрокиОплаты"],
          requiresSubsequentTermination: lease.stage === "terminated",
          depositIntentMinor: lease.depositMinor,
        },
      ),
    );
  }
  return {
    schemaVersion: 1,
    kind: "native_seed_plan",
    namespace: dataset.namespace,
    target: {
      name: "АрендаИУправлениеНедвижимостью",
      vendor: "ЭЛИАС",
      version: "3.0.211.21",
      compatibility: "8.3.27",
    },
    executionAllowed: false,
    runtimeVerified: false,
    prerequisites: [
      "Resolve organization/counterparty GUIDs by creation receipts; fill/check ordinary native objects",
      "Resolve RUB by currency code 643 and square metre by classifier code 055",
      "Verify Enum.Периодичность.Месяц exists in the live metadata (enum not included in selected XML export)",
      "Resolve service nomenclature kind and customer contract kind by native metadata/defaults",
      "Resolve each organization's actual tax settings; never infer VAT from blueprint totals",
      "Verify default payment terms after Fill() and CheckFilling()",
      "Populate/check object statuses through native business commands before rental document posting",
      "Use the copied base first; snapshot/transaction/receipt required",
    ],
    calls: {
      catalog: [
        "CreateItem()/CreateFolder()",
        "Fill() where supported",
        "SetNewObjectRef(dataset GUID)",
        "assign typed fields",
        "CheckFilling()",
        "Write()",
      ],
      document: [
        "CreateDocument()",
        "Fill()",
        "SetNewObjectRef(dataset GUID)",
        "assign header and rows",
        "CheckFilling()",
        "Write(DocumentWriteMode.Posting)",
        "verify Posted and register movements",
        "save durable receipt",
      ],
      forbidden: [
        "DataExchange.Load=true",
        "direct register writes",
        "lookup identity by display name",
        "reset existing document states",
        "synthesize native financial evidence from blueprint",
      ],
    },
    rows,
    exchangeScopes: r.accountingSources.map((source) => {
      const properties = r.properties.filter(
          (p) => p.organizationId === source.organizationId,
        ),
        propertyIds = new Set(properties.map((p) => p.id));
      const leases = r.leases.filter(
        (l) =>
          l.organizationId === source.organizationId && leaseRefs.has(l.id),
      );
      return {
        sourceLogicalId: source.id,
        configureMethod: "WH_Exchange.ConfigureRentalSource",
        schemaVersion: 1,
        organizationId: organizationRefs.get(source.organizationId),
        properties: properties.map((p) => ({
          externalId: propertyRefs.get(p.id),
          warehouseClass: p.warehouseClass,
          address: p.address,
        })),
        units: r.units
          .filter((u) => propertyIds.has(u.propertyId))
          .map((u) => ({
            externalId: unitRefs.get(u.id),
            propertyExternalId: propertyRefs.get(u.propertyId),
            type: u.type,
            entrance:
              r.entrances.find((e) => e.id === u.entranceId)?.name ?? "1",
          })),
        leases: leases.map((l) => ({
          externalId: leaseRefs.get(l.id),
          unitExternalId: unitRefs.get(l.unitId),
          rentalDocumentId: rentalDocumentRefs.get(l.id),
          baseRentServiceId: baseRentService,
          indexationPct: l.indexationPct,
        })),
        meters: [],
        meterPlanOwner:
          "native_adapter_after_required_meter_metadata_verification",
        nativeMeterBaselines: r.meters
          .filter((m) => propertyIds.has(m.propertyId))
          .map((m) => {
            const accepted = r.readings
              .filter((x) => x.meterId === m.id && x.status === "accepted")
              .sort((a, b) =>
                r.readingPeriods
                  .find((p) => p.id === a.periodId)
                  .startsOn.localeCompare(
                    r.readingPeriods.find((p) => p.id === b.periodId).startsOn,
                  ),
              );
            return {
              meterLogicalId: m.id,
              passportInitialMilli: m.initialValueMilli,
              latestAcceptedBaselineMilli:
                accepted.at(-1)?.valueMilli ?? m.initialValueMilli,
              acceptedNativeReadingsOnly: accepted.map((x) => x.id),
              pendingOrRejectedNativePostingForbidden: true,
              firstSyncBindingBaseline:
                "latest actual posted native reading; never infer from pending/rejected CRM submission",
            };
          }),
        accounts: r.accounts
          .filter((a) => a.sourceId === source.id)
          .map((a) => ({
            method: "WH_Exchange.PutAccount",
            logicalId: a.id,
            nativeAccountId: a.externalId,
            nativeContract: leaseRefs.get(a.leaseId),
            number: a.number,
            validFrom: a.validFrom,
            validTo: a.validTo,
            status: a.status,
          })),
        finance:
          "Import actual posted native document/register facts only; desired statements are scenario expectations",
      };
    }),
  };
}
