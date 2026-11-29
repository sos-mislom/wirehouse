import {
  DNS_NAMESPACE,
  uuidV5,
  syntheticInn,
  monthAt,
  monthEnd,
  dayAt,
} from "./identity.mjs";

const TEMPLATE_ASSETS = {
  "lease-agreement": "Договор аренды нежилого помещения",
  "unit-handover": "Акт приёма-передачи помещения",
  "equipment-card": "Карточка оборудования",
  "meter-commissioning": "Акт ввода прибора учёта",
  "maintenance-schedule": "График технического обслуживания",
  "service-act": "Акт выполненных работ",
  "work-estimate": "Смета работ",
  "service-request": "Заявка на обслуживание",
  "work-order": "Наряд на выполнение работ",
  "defect-report": "Дефектная ведомость",
  "reconciliation-act": "Акт сверки взаиморасчётов",
  "payment-invoice": "Счёт на оплату",
};
const TENANTS = [
  ["ООО «Кедровая Логистика»", "Ольга Миронова"],
  ["ООО «Речной Маркет»", "Дмитрий Антонов"],
  ["ООО «Уральская Упаковка»", "Светлана Зорина"],
  ["ООО «Полярный Холод»", "Игорь Власов"],
  ["ООО «Городские Комплектующие»", "Татьяна Баринова"],
  ["ООО «Лесная Мастерская»", "Артём Савельев"],
  ["ООО «Восточная Доставка»", "Юлия Захарова"],
  ["ООО «Медный Лист»", "Максим Кузнецов"],
];
const STAFF = [
  ["Наталья Котова", "admin", "administrator", null],
  ["Андрей Соколов", "manager", "property_manager", 0],
  ["Марина Волкова", "manager", "property_manager", 1],
  ["Роман Беляев", "manager", "property_manager", 2],
  ["Ирина Орлова", "manager", "dispatcher", 0],
  ["Павел Морозов", "manager", "engineer", 0],
  ["Елена Громова", "manager", "accountant", 0],
  ["Алексей Крылов", "worker", "electrician", 0],
  ["Сергей Назаров", "worker", "technician", 0],
  ["Михаил Лебедев", "worker", "electrician", 1],
  ["Олег Ершов", "worker", "technician", 1],
  ["Антон Рыбаков", "worker", "electrician", 2],
  ["Виктор Фролов", "worker", "technician", 2],
];
const TITLES = [
  ["Не включается освещение в коридоре", "electrical"],
  ["Проверить автоматику секционных ворот", "gates_ramps"],
  ["Подтекает соединение водомерного узла", "plumbing"],
  ["Вентиляция работает с повышенным шумом", "ventilation"],
  ["Восстановить обогрев погрузочной зоны", "heating"],
  ["Заменить доводчик входной двери", "access"],
  ["Проверить пожарный извещатель", "security"],
  ["Очистить водоотвод у въезда", "territory"],
  ["Осмотреть гидравлическую платформу", "loading_equipment"],
  ["Убрать упаковку из прохода", "cleaning"],
  ["Уточнить начисление за эксплуатацию", "billing"],
  ["Закрепить защитный отбойник", "damage"],
];

/** Pure blueprint. It never connects to HTTP, PostgreSQL, COM or a 1C client. */
export function createRentalDataset({ asOf = "2026-11-29" } = {}) {
  if (
    !/^\d{4}-(0[1-9]|1[0-2])-\d{2}$/.test(asOf) ||
    new Date(asOf + "T00:00:00Z").toISOString().slice(0, 10) !== asOf
  )
    throw Error("asOf must be an explicit valid ISO date");
  const namespace = uuidV5(
    DNS_NAMESPACE,
    `wirehouse/rental-presentation/v1/${asOf}`,
  );
  const records = {};
  const add = (kind, key, values) => {
    const row = { id: uuidV5(namespace, `${kind}/${key}`), key, ...values };
    (records[kind] ??= []).push(row);
    return row;
  };
  const id = (kind, key) => uuidV5(namespace, `${kind}/${key}`);
  const phone = (i) => `+1202555${String(100 + i).padStart(4, "0")}`;
  const year = asOf.slice(0, 4);
  const currentMonth = monthAt(asOf);
  const historicalMonths = [-2, -1].map((i) => monthAt(asOf, i));
  const organizations = [
    "ООО «Северная Аренда»",
    "ООО «Речное Управление»",
  ].map((name, i) =>
    add("organizations", `org-${i + 1}`, {
      name,
      inn: syntheticInn(i + 1),
      currency: "RUB",
      bankAccount: null,
      taxSettings: null,
      nativeMapping: "awaiting_actual_metadata",
    }),
  );
  const specs = [
    ["Логопарк Северный", "Екатеринбург, Транспортный проезд, 18", "A", 0],
    ["Складской комплекс Речной", "Екатеринбург, Причальная улица, 7", "B+", 1],
    ["Деловой центр Сосновый", "Екатеринбург, Сосновая улица, 24", "B", 0],
  ];
  const areas = [600, 450, 300, 240, 180, 120, 90, 60, 900, 360];
  specs.forEach(([name, address, warehouseClass, organization], p) => {
    const property = add("properties", `property-${p + 1}`, {
      name,
      address,
      warehouseClass,
      organizationId: organizations[organization].id,
      totalArea: 3600,
      rentableArea: 3300,
    });
    for (let b = 0; b < 2; b++) {
      const building = add("buildings", `property-${p + 1}-building-${b + 1}`, {
        propertyId: property.id,
        name: `Корпус ${b ? "Б" : "А"}`,
      });
      const entrance = add("entrances", `${building.key}-entrance`, {
        propertyId: property.id,
        buildingId: building.id,
        name: `Въезд ${b + 1}`,
      });
      const floors = [1, 2].map((number) =>
        add("floors", `${building.key}-floor-${number}`, {
          propertyId: property.id,
          entranceId: entrance.id,
          number,
          name: number === 1 ? "Первый этаж" : "Второй этаж",
        }),
      );
      for (let j = 0; j < 5; j++) {
        const n = b * 5 + j;
        add("units", `property-${p + 1}-unit-${n + 1}`, {
          propertyId: property.id,
          buildingId: building.id,
          entranceId: entrance.id,
          floorId: floors[j >= 3 ? 1 : 0].id,
          floor: j >= 3 ? 2 : 1,
          number: `${b ? "Б" : "А"}-${j >= 3 ? 2 : 1}${String(j + 1).padStart(2, "0")}`,
          area: areas[n],
          type: [
            "warm",
            "cold",
            "freezer",
            "office",
            "office",
            "warm",
            "office",
            "office",
            "open",
            "warm",
          ][n],
          status: n < 5 ? "occupied" : n === 9 ? "maintenance" : "vacant",
        });
      }
    }
  });
  const staff = STAFF.map(([fullName, role, persona, p], i) =>
    add("people", `person-${i + 1}`, {
      fullName,
      role,
      persona,
      propertyIds: p === null ? [] : [records.properties[p].id],
      email: `staff${String(i + 1).padStart(2, "0")}@rental.example.invalid`,
      phone: phone(i),
      enrollUser: true,
      password: null,
      externalDelivery: false,
    }),
  );
  TENANTS.forEach(([name, contactName], i) => {
    const person = add("people", `tenant-contact-${i + 1}`, {
      fullName: contactName,
      role: "tenant",
      persona: "tenant_representative",
      propertyIds: [],
      email: `contact${i + 1}@rental.example.invalid`,
      phone: phone(20 + i),
      enrollUser: true,
      password: null,
      externalDelivery: false,
    });
    add("tenants", `tenant-${i + 1}`, {
      name,
      inn: syntheticInn(101 + i),
      contactName,
      contactPersonId: person.id,
      phone: person.phone,
      email: person.email,
      riskLevel: [
        "low",
        "medium",
        "low",
        "low",
        "medium",
        "low",
        "high",
        "low",
      ][i],
      status: "active",
    });
  });
  ["Валерий Чернов", "Лариса Тихонова"].forEach((fullName, i) =>
    add("people", `owner-${i + 1}`, {
      fullName,
      role: "tenant",
      persona: "owner",
      propertyIds: [records.properties[i].id],
      email: `owner${i + 1}@rental.example.invalid`,
      phone: phone(40 + i),
      enrollUser: true,
      password: null,
      externalDelivery: false,
    }),
  );
  for (let p = 0; p < 3; p++)
    for (let n = 0; n < 5; n++) {
      const i = p * 5 + n,
        unit = records.units[p * 10 + n];
      add("leases", `lease-${i + 1}`, {
        propertyId: unit.propertyId,
        unitId: unit.id,
        tenantId: records.tenants[i % 8].id,
        organizationId: records.properties[p].organizationId,
        contractNumber: `АР-${year}-${String(i + 1).padStart(3, "0")}`,
        stage:
          i === 14 ? "signed" : [3, 8].includes(i) ? "prolongation" : "active",
        startDate: `${monthAt(asOf, -6)}-01`,
        endDate:
          i === 3 ? dayAt(asOf, 20).slice(0, 10) : `${Number(year) + 1}-12-31`,
        ratePerSqmMinor: (750 + 50 * (i % 4)) * 100,
        depositMinor: unit.area * (750 + 50 * (i % 4)) * 100,
        indexationPct: 5,
        accountingMaster: n === 4 ? "local" : "one_c",
      });
    }
  [0, 1].forEach((p) =>
    add("leases", `historical-lease-${p + 1}`, {
      propertyId: records.properties[p].id,
      unitId: records.units[p * 10 + 5].id,
      tenantId: records.tenants[6 + p].id,
      organizationId: records.properties[p].organizationId,
      contractNumber: `АР-${year}-${String(70 + p).padStart(3, "0")}`,
      stage: "terminated",
      startDate: `${monthAt(asOf, -8)}-01`,
      endDate: monthEnd(monthAt(asOf, -3)),
      ratePerSqmMinor: 70000,
      depositMinor: 8400000,
      indexationPct: 0,
      accountingMaster: "one_c",
    }),
  );
  add("leases", "formed-lease", {
    propertyId: records.properties[2].id,
    unitId: records.units[25].id,
    tenantId: records.tenants[2].id,
    organizationId: records.properties[2].organizationId,
    contractNumber: `АР-${year}-090`,
    stage: "formed",
    startDate: `${monthAt(asOf, 1)}-01`,
    endDate: `${Number(year) + 1}-12-31`,
    ratePerSqmMinor: 80000,
    depositMinor: 9600000,
    indexationPct: 5,
    accountingMaster: "local",
  });
  const personaPermissions = {
    property_manager: [
      "workspace.read",
      "documents.read",
      "documents.write",
      "tickets.write",
      "tickets.accept",
      "portfolio.write",
      "leases.write",
      "readings.review",
      "equipment.write",
      "maintenance.write",
      "estimates.write",
      "estimates.approve",
    ],
    dispatcher: ["workspace.read", "documents.read", "tickets.write"],
    engineer: [
      "workspace.read",
      "documents.read",
      "documents.write",
      "readings.review",
      "equipment.write",
      "maintenance.write",
      "meters.write",
      "tickets.accept",
    ],
    accountant: [
      "workspace.read",
      "documents.read",
      "finance.read",
      "billing.write",
      "leases.write",
    ],
    worker: [
      "workspace.read",
      "documents.read",
      "tickets.write",
      "meters.write",
      "readings.submit",
    ],
  };
  staff
    .filter((p) => p.role !== "admin")
    .forEach((person) =>
      person.propertyIds.forEach((propertyId) =>
        add("assignments", `${person.key}-${propertyId}`, {
          personId: person.id,
          businessRole: person.role,
          scopeType: "property",
          scopeId: propertyId,
          permissions:
            personaPermissions[person.persona] ?? personaPermissions.worker,
          validFrom: `${monthAt(asOf, -8)}-01`,
          validTo: null,
          retainHistory: false,
        }),
      ),
    );
  records.leases
    .filter((l) =>
      ["active", "signed", "prolongation", "terminated"].includes(l.stage),
    )
    .forEach((lease) =>
      add("assignments", `${lease.key}-representative`, {
        personId: records.tenants.find((t) => t.id === lease.tenantId)
          .contactPersonId,
        businessRole: "tenant",
        scopeType: "lease",
        scopeId: lease.id,
        permissions: [
          "workspace.read",
          "documents.read",
          "tickets.write",
          "finance.read",
          "readings.submit",
          "work.approve",
          "tickets.accept",
        ],
        validFrom: lease.startDate,
        validTo: lease.stage === "terminated" ? lease.endDate : null,
        retainHistory: lease.stage === "terminated",
      }),
    );
  records.people
    .filter((p) => p.persona === "owner")
    .forEach((person) =>
      add("assignments", `${person.key}-property`, {
        personId: person.id,
        businessRole: "owner",
        scopeType: "property",
        scopeId: person.propertyIds[0],
        permissions: ["workspace.read", "documents.read", "tickets.write"],
        validFrom: `${monthAt(asOf, -8)}-01`,
        validTo: null,
        retainHistory: false,
      }),
    );
  const sources = organizations.map((organization, i) =>
    add("accountingSources", `rental-source-${i + 1}`, {
      name: `Учёт аренды · ${organization.name}`,
      organizationId: organization.id,
      environment: "test",
      active: false,
      configuration: 'Аренда и управление недвижимостью для "1С:Бухгалтерия 8"',
      nativeMetadataStatus: "awaiting_verified_export",
      automaticDelivery: false,
    }),
  );
  records.leases
    .filter((l) => l.accountingMaster === "one_c")
    .forEach((lease, i) =>
      add("accounts", `account-${i + 1}`, {
        sourceId: sources.find((s) => s.organizationId === lease.organizationId)
          .id,
        externalId: id("nativeIdentities", `account-${i + 1}`),
        leaseId: lease.id,
        number: `ЛС-${String(101 + i).padStart(6, "0")}`,
        validFrom: lease.startDate,
        validTo: lease.stage === "terminated" ? lease.endDate : null,
        status: lease.stage === "terminated" ? "closed" : "active",
      }),
    );
  records.accounts.forEach((account, i) => {
    const lease = records.leases.find((l) => l.id === account.leaseId),
      unit = records.units.find((u) => u.id === lease.unitId);
    const months =
      account.status === "closed"
        ? [-4, -3].map((n) => monthAt(asOf, n))
        : [...historicalMonths, currentMonth];
    let opening = i % 3 === 0 ? 2000000 : 0;
    months.forEach((period, monthIndex) => {
      const rent = unit.area * lease.ratePerSqmMinor,
        utilities = (5000 + i * 700) * 100,
        charged = rent + utilities;
      const paid =
        i % 4 === 0
          ? charged + Math.max(0, opening)
          : i % 4 === 1
            ? Math.floor((charged * 65) / 100)
            : i % 4 === 2
              ? 0
              : charged + 100000;
      const closing = opening + charged - paid;
      add("statements", `${account.key}-${period}`, {
        sourceId: account.sourceId,
        accountId: account.id,
        leaseId: lease.id,
        period,
        currency: "RUB",
        openingMinor: opening,
        chargedMinor: charged,
        paidMinor: paid,
        closingMinor: closing,
        version: 1,
        asOf: `${period === currentMonth ? asOf : monthEnd(period)}T12:00:00Z`,
        nativeEvidenceRequired: true,
        lines: [
          {
            externalId: id("nativeIdentities", `${account.key}-${period}-rent`),
            service: "Арендная плата",
            amountMinor: rent,
            vatRate: null,
            vatAmountMinor: null,
          },
          {
            externalId: id(
              "nativeIdentities",
              `${account.key}-${period}-utilities`,
            ),
            service: "Эксплуатация и коммунальные услуги",
            amountMinor: utilities,
            vatRate: null,
            vatAmountMinor: null,
          },
        ],
      });
      opening = closing;
    });
  });
  records.leases
    .filter(
      (l) =>
        l.accountingMaster === "local" &&
        ["active", "signed", "prolongation"].includes(l.stage),
    )
    .forEach((lease, i) =>
      [...historicalMonths, currentMonth].forEach((period, m) => {
        const unit = records.units.find((u) => u.id === lease.unitId),
          rent = unit.area * lease.ratePerSqmMinor,
          variable = (2000 + i * 600) * 100;
        const invoice = add("invoices", `${lease.key}-${period}`, {
          leaseId: lease.id,
          propertyId: lease.propertyId,
          tenantId: lease.tenantId,
          unitId: lease.unitId,
          period,
          dueDate: `${period}-05`,
          rentMinor: rent,
          variableMinor: variable,
          totalMinor: rent + variable,
          accountingMaster: "local",
        });
        const paid =
          (i + m) % 3 === 0
            ? invoice.totalMinor
            : (i + m) % 3 === 1
              ? Math.floor(invoice.totalMinor / 2)
              : 0;
        if (paid)
          add("payments", `${invoice.key}-payment`, {
            invoiceId: invoice.id,
            amountMinor: paid,
            paidAt: `${period}-04T09:00:00Z`,
            method: "bank_transfer",
            reference: `Платёжное поручение №${410 + i * 10 + m}`,
            bankAccount: null,
            externalDelivery: false,
          });
      }),
    );
  const workers = (p) =>
    staff.filter(
      (x) =>
        x.role === "worker" && x.propertyIds.includes(records.properties[p].id),
    );
  for (let p = 0; p < 3; p++) {
    const property = records.properties[p];
    const team = add("teams", `team-${p + 1}`, {
      propertyId: property.id,
      name: "Служба эксплуатации",
      memberIds: workers(p).map((x) => x.id),
      reviewerId: staff[p + 1].id,
      active: true,
    });
    [
      "gates_ramps",
      "electrical",
      "plumbing",
      "heating",
      "ventilation",
      "maintenance",
    ].forEach((category) =>
      add("dispatchRules", `${team.key}-${category}`, {
        propertyId: property.id,
        category,
        teamId: team.id,
        reviewerId: staff[p + 1].id,
        active: true,
      }),
    );
    [
      "Секционные ворота №1",
      "Секционные ворота №2",
      "Приточная вентиляция",
      "Насосная группа",
      "Пожарная сигнализация",
      "Узел учёта тепла",
    ].forEach((name, e) =>
      add("equipment", `property-${p + 1}-equipment-${e + 1}`, {
        propertyId: property.id,
        unitId: records.units[p * 10 + (e % 4)].id,
        name,
        serialNumber: `ОБ-${p + 1}${String(e + 1).padStart(3, "0")}`,
        condition: e === 2 ? "maintenance" : "operational",
        responsibleId: workers(p)[e % 2].id,
      }),
    );
    [
      "Автоматика ворот",
      "Электрощитовая",
      "Вентиляционные фильтры",
      "Пожарная сигнализация",
    ].forEach((name, n) =>
      add("maintenancePlans", `property-${p + 1}-maintenance-${n + 1}`, {
        propertyId: property.id,
        equipmentId: records.equipment[p * 6 + n].id,
        unitId: records.units[p * 10 + n].id,
        name: `Обслуживание: ${name.toLocaleLowerCase("ru-RU")}`,
        intervalUnit: n === 0 ? "weeks" : "months",
        intervalValue: n === 3 ? 3 : 1,
        nextAt: dayAt(asOf, [1, -3, 12, 30][n]),
        teamId: team.id,
        assignedTo: workers(p)[n % 2].id,
        reviewerId: staff[p + 1].id,
        checklist: [
          "Осмотреть узел",
          "Проверить крепления",
          "Проверить работу под нагрузкой",
          "Записать результат",
        ],
      }),
    );
    [
      "Обслуживание ворот",
      "Осмотр электрооборудования",
      "Очистка вентиляции",
    ].forEach((name, i) =>
      add("services", `property-${p + 1}-service-${i + 1}`, {
        propertyId: property.id,
        name,
        paid: i !== 1,
        basePriceMinor: [1200000, 0, 850000][i],
        active: true,
      }),
    );
    [
      "Светильник светодиодный",
      "Автоматический выключатель",
      "Фильтр вентиляционный",
    ].forEach((name, i) =>
      add("materials", `property-${p + 1}-material-${i + 1}`, {
        propertyId: property.id,
        name,
        unit: "шт.",
        priceMinor: [240000, 135000, 390000][i],
        active: true,
      }),
    );
    add("contractors", `contractor-${p + 1}`, {
      propertyId: property.id,
      name: [
        "ООО «Мастер Сервис»",
        "ООО «Технопоток»",
        "ООО «Ритм Инжиниринг»",
      ][p],
      inn: syntheticInn(201 + p),
      contact: `service${p + 1}@rental.example.invalid`,
      active: true,
      externalDelivery: false,
    });
    [-2, -1, 0, 1].forEach((offset) => {
      const month = monthAt(asOf, offset);
      add("readingPeriods", `property-${p + 1}-${month}`, {
        propertyId: property.id,
        name: new Intl.DateTimeFormat("ru-RU", {
          month: "long",
          year: "numeric",
          timeZone: "UTC",
        }).format(new Date(month + "-01T12:00:00Z")),
        startsOn: month + "-01",
        endsOn: monthEnd(month),
        photoRequired: p === 0 && offset === 0,
        thresholdPercent: 150,
      });
    });
    for (let n = 0; n < 8; n++) {
      const resource =
          n === 7 ? "heating" : n % 2 === 0 ? "water" : "electricity",
        unit = n < 6 ? records.units[p * 10 + n] : null;
      const lease = unit
        ? records.leases.find(
            (l) => l.unitId === unit.id && l.stage !== "terminated",
          )
        : null;
      const account = lease
        ? records.accounts.find((a) => a.leaseId === lease.id)
        : null;
      const initial =
        p === 0 && n === 0
          ? 196492
          : p === 0 && n === 1
            ? 850518
            : resource === "electricity"
              ? 18000000 + p * 100000 + n * 10000
              : 100000 + p * 10000 + n * 1000;
      const delta =
        p === 0 && n < 2
          ? 10000
          : resource === "electricity"
            ? 1250000
            : resource === "heating"
              ? 12000
              : 18000;
      const meter = add("meters", `property-${p + 1}-meter-${n + 1}`, {
        propertyId: property.id,
        unitId: unit?.id ?? null,
        accountId: account?.id ?? null,
        name:
          n === 0
            ? "Водомер В-101"
            : n === 1 && p === 0
              ? "Водомер В-102"
              : `${resource === "water" ? "Водомер" : resource === "heating" ? "Теплосчётчик" : "Электросчётчик"} ${n < 6 ? unit.number : "общего ввода"}`,
        resource: p === 0 && n === 1 ? "water" : resource,
        scope: n < 6 ? "individual" : "common",
        serialNumber: `ПУ-${year}-${p + 1}${String(n + 1).padStart(3, "0")}`,
        initialValueMilli: initial,
        tariffMinor:
          resource === "electricity" && !(p === 0 && n === 1)
            ? 720
            : resource === "heating"
              ? 210000
              : 9500,
        active: n !== 5,
        responsibleId: workers(p)[n % 2].id,
      });
      if (!meter.active) continue;
      historicalMonths.forEach((period, m) =>
        add("readings", `${meter.key}-${period}`, {
          meterId: meter.id,
          periodId: id("readingPeriods", `property-${p + 1}-${period}`),
          accountId: meter.accountId,
          previousMilli: initial + m * delta,
          valueMilli: initial + (m + 1) * delta,
          status: "accepted",
          photoAssetKey: null,
          reviewerId: staff[p + 1].id,
          submittedBy: lease
            ? records.tenants.find((t) => t.id === lease.tenantId)
                .contactPersonId
            : meter.responsibleId,
        }),
      );
      if ((p === 0 && n > 1) || (p > 0 && n === 7)) continue;
      const status =
        p === 0
          ? n === 0
            ? "pending"
            : "accepted"
          : ["accepted", "pending", "rejected"][n % 3];
      add("readings", `${meter.key}-${currentMonth}`, {
        meterId: meter.id,
        periodId: id("readingPeriods", `property-${p + 1}-${currentMonth}`),
        accountId: meter.accountId,
        previousMilli: initial + 2 * delta,
        valueMilli:
          p === 0 && n === 1
            ? 880518
            : initial + (n === 4 && p > 0 ? 8 : 3) * delta,
        status,
        photoAssetKey:
          p === 0 ? (n === 0 ? "meter-226492" : "meter-880518") : null,
        reviewerId: status === "pending" ? null : staff[p + 1].id,
        reviewReason:
          status === "rejected" ? "Проверьте значение по шкале прибора" : "",
        submittedBy: lease
          ? records.tenants.find((t) => t.id === lease.tenantId).contactPersonId
          : meter.responsibleId,
      });
    }
  }
  const statuses = [
    ...Array(8).fill("new"),
    ...Array(6).fill("accepted"),
    ...Array(5).fill("in_progress"),
    ...Array(5).fill("completed"),
    ...Array(6).fill("closed"),
    ...Array(2).fill("rejected"),
    ...Array(2).fill("waiting_tenant"),
    ...Array(2).fill("deferred"),
  ];
  statuses.forEach((status, i) => {
    const p = i % 3,
      local = Math.floor(i / 3),
      lease = records.leases[p * 5 + (local % 4)],
      unit = records.units.find((u) => u.id === lease.unitId),
      [title, category] = TITLES[local],
      paid = [0, 5, 10, 15, 20, 25, 26, 30].includes(i),
      account = records.accounts.find((a) => a.leaseId === lease.id),
      assigned = status !== "new" || i % 2 === 0;
    const ticket = add("tickets", `ticket-${i + 1}`, {
      propertyId: records.properties[p].id,
      unitId: unit.id,
      leaseId: lease.id,
      tenantId: lease.tenantId,
      title,
      description: [
        "Требуется осмотр и устранение неисправности. Доступ в помещение согласован с ответственным.",
        "Проверить узел, заменить изношенные детали и записать результат осмотра.",
      ][local % 2],
      category,
      priority: ["high", "medium", "urgent", "low"][i % 4],
      status,
      assignedTo: assigned ? workers(p)[local % 2].id : null,
      reviewerId: staff[p + 1].id,
      createdBy: records.tenants.find((t) => t.id === lease.tenantId)
        .contactPersonId,
      dueAt: dayAt(asOf, [-4, 1, 3, -1, 7][i % 5]),
      workflowState: {
        new: paid ? "awaiting_approval" : assigned ? "assigned" : "registered",
        accepted: "assigned",
        in_progress: "in_progress",
        completed: "awaiting_acceptance",
        closed: "closed",
        rejected: "rejected",
        waiting_tenant: "paused",
        deferred: "paused",
      }[status],
      paid,
      amountMinor: paid ? (15000 + i * 250) * 100 : 0,
      accountId: account.id,
      requireBeforePhoto: status === "new" && i < 4,
      requireAfterPhoto: status === "new" && i < 4,
      termsVersion: 1,
      approvedVersion: paid && !["new", "rejected"].includes(status) ? 1 : null,
      resultVersion: 1,
      planId:
        i >= 8 && i < 16
          ? records.maintenancePlans[p * 4 + (local % 4)].id
          : null,
      historyMode: "create_through_authorized_transitions",
      preparedAcceptanceClaimed: false,
    });
    add("comments", `${ticket.key}-first`, {
      ticketId: ticket.id,
      authorId: ticket.createdBy,
      content:
        "Ответственный на месте с 09:00 до 18:00. Перед началом работ сообщите время визита.",
      createdAt: dayAt(asOf, -2),
    });
    add("comments", `${ticket.key}-reply`, {
      ticketId: ticket.id,
      authorId: staff[p + 1].id,
      content:
        "Обращение принято. Исполнитель проверит оборудование и сообщит результат.",
      createdAt: dayAt(asOf, -1),
    });
  });
  records.tickets
    .filter((t) => t.paid)
    .forEach((ticket, i) => {
      const estimate = add("estimates", `estimate-${i + 1}`, {
        ticketId: ticket.id,
        propertyId: ticket.propertyId,
        accountId: ticket.accountId,
        name: `Смета: ${ticket.title.toLocaleLowerCase("ru-RU")}`,
        contractorId: records.contractors.find(
          (c) => c.propertyId === ticket.propertyId,
        ).id,
        targetStatus: [
          "draft",
          "submitted",
          "approved",
          "approved",
          "approved",
          "acted",
          "acted",
          "rejected",
        ][i],
        netMinor: ticket.amountMinor,
        vatRate: "0",
        vatMinor: 0,
        totalMinor: ticket.amountMinor,
        taxTreatment: "fictional_zero_rate_not_native_tax_configuration",
        lines: [
          {
            description: "Работы по обслуживанию оборудования",
            kind: "labor",
            quantity: 1,
            unit: "усл.",
            unitPriceMinor: ticket.amountMinor,
            netMinor: ticket.amountMinor,
            vatMinor: 0,
            totalMinor: ticket.amountMinor,
          },
        ],
        actualNativeTaxSettingsRequired: true,
      });
      if (estimate.targetStatus === "acted")
        add("serviceActs", `act-${i + 1}`, {
          estimateId: estimate.id,
          ticketId: ticket.id,
          accountId: ticket.accountId,
          number: `АК-${year}-${String(i + 1).padStart(3, "0")}`,
          date: asOf,
          totalMinor: estimate.totalMinor,
          nativePosting: "not_requested",
          deliverOnlyAfterActualAcceptance: true,
        });
    });
  const document = (kind, entity, template, extension = "pdf", suffix = "") =>
    add(
      "documents",
      `${kind}-${entity.key}-${template}-${extension}${suffix ? "-" + suffix : ""}`,
      {
        propertyId:
          entity.propertyId ??
          records.leases.find((l) => l.id === entity.leaseId)?.propertyId,
        entityType: kind,
        entityId: entity.id,
        name: `Бланк: ${TEMPLATE_ASSETS[template]}${suffix ? " · " + suffix : ""}`,
        category:
          template === "lease-agreement"
            ? "contract"
            : template.includes("act") || template === "unit-handover"
              ? "act"
              : "instruction",
        sourceAssetKey: `${template}.${extension}`,
        fileName: `${TEMPLATE_ASSETS[template]} — бланк.${extension}`,
        formType: "blank",
        signed: false,
        nativeDocumentClaimed: false,
      },
    );
  records.leases.forEach((l) => {
    document("leases", l, "lease-agreement", "docx");
    document("leases", l, "unit-handover");
  });
  records.equipment
    .filter((_, i) => i % 3 === 0)
    .forEach((x) => document("equipment", x, "equipment-card"));
  records.meters
    .filter((_, i) => i % 4 === 0)
    .forEach((x) => document("meters", x, "meter-commissioning"));
  records.maintenancePlans
    .filter((_, i) => i < 2)
    .forEach((x) =>
      document(
        "equipment",
        records.equipment.find((e) => e.id === x.equipmentId),
        "maintenance-schedule",
      ),
    );
  records.serviceActs.forEach((x) =>
    document(
      "tickets",
      records.tickets.find((t) => t.id === x.ticketId),
      "service-act",
    ),
  );
  records.estimates.forEach((x) =>
    document(
      "tickets",
      records.tickets.find((t) => t.id === x.ticketId),
      "work-estimate",
    ),
  );
  records.tickets
    .filter((_, i) => i % 6 === 0)
    .forEach((x) => document("tickets", x, "work-order"));
  records.accounts.forEach((x) =>
    document("personal_accounts", x, "reconciliation-act"),
  );
  records.invoices.forEach((x) =>
    document(
      "leases",
      records.leases.find((l) => l.id === x.leaseId),
      "payment-invoice",
      "pdf",
      x.period,
    ),
  );
  const photoAssets = [
    {
      key: "meter-226492",
      relativePath: "docs/demo-2026-11-06/Фото счётчика — 226.492.jpg",
      valueMilli: 226492,
      type: "real_reference_photo",
      claimedCaptureAtProperty: false,
    },
    {
      key: "meter-880518",
      relativePath: "docs/demo-2026-11-06/Фото счётчика — 880.518.jpg",
      valueMilli: 880518,
      type: "real_reference_photo",
      claimedCaptureAtProperty: false,
    },
  ];
  return {
    schemaVersion: 1,
    datasetVersion: "rental-presentation-v1",
    namespace,
    asOf,
    currency: "RUB",
    amountUnit: "kopeck",
    readingUnit: "one_thousandth_of_resource_unit",
    records,
    photoAssets,
    executionPolicy: {
      kind: "offline_blueprint",
      sourceEnvironment: "test",
      nativeMappingVerified: false,
      credentialsIncluded: false,
      outboundContactDelivery: false,
      pushDelivery: false,
      productionWrites: false,
      nativeWrites: false,
      nativeConfigurationMetadataRequired: true,
      lookupByDisplayNameForbidden: true,
      createOnlyWithDurableReceipt: true,
    },
    provenance: {
      synthetic: true,
      displayLabelsIntentionallyOrdinary: true,
      innChecksumValidButRegistryNotVerified: true,
      addressesFictional: true,
      realBankDetailsIncluded: false,
      fictionalPhoneSource: "https://nanpa.com/numbering/555-line-numbers",
      reservedDomainSource:
        "https://www.iana.org/assignments/special-use-domain-names",
    },
  };
}
