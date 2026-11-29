import { monthAt, uuidV5 } from "./identity.mjs";
import { validateRentalDataset } from "./validate.mjs";

/** Presentation recipes are plans, never evidence that the steps have passed. */
export function createScenarios(dataset) {
  validateRentalDataset(dataset);
  const r = dataset.records;
  const byKey = (kind, key) => r[kind].find((x) => x.key === key).id;
  const issuedMaintenance = r.tickets.find((t) => t.planId);
  const recipe = (
    key,
    role,
    title,
    refs,
    steps,
    expected,
    requirements = [],
  ) => ({
    key,
    role,
    title,
    refs,
    steps,
    expected,
    requirements,
    execution: "not_run",
    requiresAuthorizedRuntime: true,
  });
  return {
    schemaVersion: 1,
    namespace: dataset.namespace,
    runtimePassClaimed: false,
    prerequisites: [
      "Проверенная копия базы 1С и резервная копия",
      "Сопоставление родных GUID и подтверждённые настройки НДС",
      "Отдельное создание учётных записей и назначений доступа",
      "Отключённая внешняя доставка для вымышленных контактов",
      "Сохранённый манифест создания; существующие записи не сбрасываются",
    ],
    roles: r.people.map((p) => ({
      personId: p.id,
      name: p.fullName,
      platformRole: p.role,
      persona: p.persona,
      credentialState: "not_provisioned",
      propertyIds: p.propertyIds,
    })),
    scenarios: [
      recipe(
        "tenant-free-request",
        "tenant",
        "Обращение арендатора и результат работ",
        {
          ticketId: byKey("tickets", "ticket-4"),
          tenantId: r.tickets[3].tenantId,
        },
        [
          "Открыть своё помещение → Заявки",
          "Назначить исполнителя через диспетчера",
          "Исполнитель прикладывает настоящее фото до работ и начинает работу",
          "Выполнить чек-лист, приложить фото результата и отправить на приёмку",
          "Принимающий проверяет результат; исполнитель закрывает обращение",
          "Арендатор видит окончательный статус, переписку и свои файлы",
        ],
        [
          "Одинаковый статус во всех доступных ролях",
          "Закрытие проходит только после реальной приёмки",
          "Другой арендатор не получает запись или вложения",
        ],
        ["E2E-08", "ACC-009"],
      ),
      recipe(
        "repeatable-meter-registration",
        "tenant",
        "Новый прибор и показание в текущем месяце",
        {
          propertyId: r.properties[0].id,
          leaseId: r.leases[0].id,
          accountId: r.accounts[0].id,
          referencePhoto: "meter-226492",
        },
        [
          "Создать новый прибор с уникальным номером запуска и начальным значением 216,492 м³",
          "Выбрать текущий месяц календарём",
          "Указать 226,492 м³ и прикрепить референсное фото с таким значением",
          "Передать инженеру; инженер проверяет значение и принимает",
          "Открыть принятое показание у арендатора",
          "На следующей демонстрации создать другой прибор; историю и запрет дубля за месяц сохранить",
        ],
        [
          "Предыдущее значение 216,492 и единица м³ видны до отправки",
          "Одна подача на прибор и период",
          "После принятия следующая форма использует 226,492",
          "Референсное фото не выдаётся за съёмку вымышленного объекта",
        ],
        ["USR-013", "E2E-16"],
      ),
      recipe(
        "engineer-review",
        "manager",
        "Проверка обычного и аномального расхода",
        {
          meterId: r.meters[0].id,
          pendingReadingId: r.readings.find(
            (x) => x.meterId === r.meters[0].id && x.status === "pending",
          ).id,
        },
        [
          "Показания → На проверке",
          "Открыть фото, предыдущие значения и расход",
          "Принять корректное показание; аномальное вернуть с причиной",
          "Перейти в журнал обмена и проверить исходящее событие",
          "В 1С открыть родной документ показаний и движения регистра",
        ],
        [
          "Принятое значение становится исходным",
          "Отклонение содержит понятную причину",
          "Успех 1С подтверждается родным документом и движениями, а не одной очередью",
        ],
        ["INT-008", "USR-016"],
      ),
      recipe(
        "paid-work",
        "manager",
        "Согласование платной работы и акт",
        {
          ticketId: r.tickets[0].id,
          estimateId: r.estimates[0].id,
          accountId: r.tickets[0].accountId,
        },
        [
          "Подготовить смету по обращению",
          "Арендатор согласует актуальную версию цены и условий",
          "Исполнитель выполняет согласованные работы с фото и чек-листом",
          "Принимающий принимает результат",
          "Проверить предусмотренное ТЗ подтверждение оплаты; закрыть работу",
          "Выпустить акт из принятой сметы",
          "Дождаться обмена и открыть родную реализацию/акт в 1С",
        ],
        [
          "Старая версия согласования не разрешает новую цену",
          "Акт не появляется до принятого результата",
          "Сумма сметы и акта совпадает",
          "Один исходящий факт даёт один документ 1С",
        ],
        ["ACC-017"],
      ),
      recipe(
        "worker-offline",
        "worker",
        "Работа без сети и восстановление",
        { ticketId: r.tickets[14].id },
        [
          "Загрузить назначенную задачу и обязательные файлы",
          "Выполнить подготовку и реальные обязательные фото",
          "Отключить только сеть приложения в управляемой проверке",
          "Отправить результат и фото; перезапустить своё приложение",
          "Восстановить сеть и дождаться пустой очереди",
          "После приёмки повторить закрытие без сети, затем восстановить связь",
        ],
        [
          "Черновик и очередь переживают перезапуск",
          "По одному результату, фото и закрытию на сервере",
          "Статус совпадает с CRM и кабинетом арендатора",
        ],
        ["E2E-09", "ACC-021"],
      ),
      recipe(
        "dispatcher-daily",
        "manager",
        "Диспетчер: срочные и просроченные",
        { propertyId: r.properties[0].id, teamId: r.teams[0].id },
        [
          "Заявки → свой объект → срочные/просроченные",
          "Открыть новую заявку и проверить помещение, контакты и документы",
          "Назначить службу и свободного исполнителя",
          "Проверить уведомление и доступ исполнителя",
          "Отследить паузу и возврат заявки в работу",
        ],
        [
          "Приоритетные действия доступны без длинного прокручивания",
          "Чужой объект не входит в выдачу",
          "Назначение и история не теряются",
        ],
      ),
      recipe(
        "maintenance-calendar",
        "worker",
        "ППР из календаря исполнителя",
        {
          planId: issuedMaintenance.planId,
          issuedTicketId: issuedMaintenance.id,
        },
        [
          "Управляющий открывает график ППР и назначает службу/исполнителя",
          "Исполнитель открывает календарь и назначенное задание",
          "Заполняет чек-лист и результат",
          "Принимающий принимает выполненную работу",
          "Проверить следующий срок и отчёт выполнения",
        ],
        [
          "Задание видно именно в календаре, а не только в общем списке",
          "Повторная выдача не создаёт второй экземпляр",
        ],
        ["PPR-008"],
      ),
      recipe(
        "accountant-statements",
        "manager",
        "Бухгалтер: начисления, оплаты и сверка",
        { accountId: r.accounts[0].id, localInvoiceId: r.invoices[0].id },
        [
          "Лицевые счета → открыть счёт с источником 1С",
          "Сверить начальное сальдо, начислено, оплачено и конечное сальдо с 1С",
          "Открыть выписку и скачать незаполненный бланк сверки",
          "Для отдельного договора локального учёта провести частичную оплату",
          "Повторить ту же команду с тем же ключом идемпотентности",
        ],
        [
          "Локальная оплата не подменяет финансовые данные счёта 1С",
          "Сальдо переносится между периодами",
          "Повтор команды не удваивает оплату",
        ],
      ),
      recipe(
        "owner-scope",
        "tenant",
        "Собственник: свой объект и границы финансов",
        {
          personId: byKey("people", "owner-1"),
          propertyId: r.properties[0].id,
        },
        [
          "Войти как собственник",
          "Открыть свой объект, свободные помещения и доступные документы",
          "Открыть чужой объект по прямому URL",
          "Попытаться открыть финансы чужого арендатора",
        ],
        [
          "Свой объект доступен",
          "Чужие объекты и личные счета недоступны",
          "Собственник не получает финансы арендатора без отдельного назначения",
        ],
      ),
      recipe(
        "administrator-exchange",
        "admin",
        "Двусторонний обмен и повторная доставка",
        { sourceId: r.accountingSources[0].id, accountId: r.accounts[0].id },
        [
          "В 1С изменить имя помещения или условия одного договора штатным документом",
          "Запустить обмен → открыть ту же карточку сайта",
          "Передать показание с сайта и принять инженером",
          "Дождаться исходящей доставки; открыть документ в 1С",
          "Повторить доставку с тем же ID",
          "Открыть журналы обеих сторон и сопоставить ID, версию и результат",
        ],
        [
          "Данные 1С видны на сайте без ручного повторного ввода",
          "На стороне 1С создан один родной документ",
          "Повтор события безопасен",
          "Документы разных организаций и договоров не смешиваются",
        ],
        ["INT-008"],
      ),
    ],
    materialization: {
      actorEnrollment:
        "Separate approved user provisioning; native contact import does not create logins",
      ticketHistory:
        "Use authorized domain commands in order, with real attachments and acknowledgements; never assign final workflow fields directly",
      targetStatusesAreRecipes: true,
      historicalAcceptanceFabricated: false,
      nativeFinance:
        "Statements describe desired scenarios only. Import balances from actual native postings; never inject planned totals as evidence",
    },
  };
}

export function createRepeatableMeterRecipe(dataset, scenarioRun) {
  if (!/^[a-zA-Z0-9_-]{1,40}$/.test(scenarioRun ?? ""))
    throw Error("Explicit scenarioRun is required");
  const meter = dataset.records.meters[0];
  return {
    logicalId: uuidV5(dataset.namespace, `presentation-meter/${scenarioRun}`),
    scenarioRun,
    name: `Водомер В-101 · ${scenarioRun}`,
    serialNumber: `ПУ-В101-${scenarioRun}`,
    propertyId: meter.propertyId,
    unitId: meter.unitId,
    accountId: meter.accountId,
    resource: "water",
    unit: "м³",
    initialValueMilli: 216492,
    valueMilli: 226492,
    month: monthAt(dataset.asOf),
    photoAssetKey: "meter-226492",
    execution: "not_run",
  };
}
