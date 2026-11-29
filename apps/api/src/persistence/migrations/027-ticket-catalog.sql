-- Configurable product types retain the existing integration category keys.
CREATE TABLE warehouse.ticket_types (
  _sequence bigint GENERATED ALWAYS AS IDENTITY,
  id text PRIMARY KEY,
  property_id text NOT NULL REFERENCES warehouse.properties(id) DEFERRABLE INITIALLY DEFERRED,
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 300),
  base_category text NOT NULL CHECK (base_category IN ('gates_ramps','electrical','plumbing','heating','security','territory','loading_equipment','ventilation','maintenance','billing','access','damage','cleaning','other')),
  active boolean NOT NULL, is_default boolean NOT NULL,
  team_id text REFERENCES warehouse.service_teams(id) DEFERRABLE INITIALLY DEFERRED,
  reviewer_id text REFERENCES warehouse.users(id) DEFERRABLE INITIALLY DEFERRED,
  paid boolean NOT NULL, require_before_photo boolean NOT NULL, require_after_photo boolean NOT NULL, require_initial_photo boolean NOT NULL,
  required_fields jsonb NOT NULL CHECK (jsonb_typeof(required_fields)='array'),
  checklist jsonb NOT NULL CHECK (jsonb_typeof(checklist)='array'),
  fields jsonb NOT NULL CHECK (jsonb_typeof(fields)='array'),
  sla jsonb NOT NULL CHECK (jsonb_typeof(sla)='object'),
  version integer NOT NULL CHECK (version>0), created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL,
  default_group text GENERATED ALWAYS AS (CASE WHEN active AND is_default THEN property_id||':'||base_category ELSE NULL END) STORED,
  CHECK (NOT is_default OR active),
  UNIQUE(default_group) DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX ticket_types_property ON warehouse.ticket_types(property_id,active);
INSERT INTO warehouse.ticket_types(id,property_id,title,base_category,active,is_default,team_id,reviewer_id,paid,require_before_photo,require_after_photo,require_initial_photo,required_fields,checklist,fields,sla,version,created_at,updated_at)
SELECT 'ticket-type-'||md5(p.id||':'||c.category),p.id,c.title,c.category,true,true,r.team_id,r.reviewer_id,false,c.technical,c.technical,false,'[]'::jsonb,c.checklist,'[]'::jsonb,'{"calendar":"24x7","reactionMinutes":{"urgent":15,"high":60,"medium":240,"low":480},"completionMinutes":{"urgent":240,"high":720,"medium":2880,"low":5760},"pauseStates":["paused","awaiting_approval","awaiting_acceptance"],"escalateReaction":true,"escalateCompletion":true}'::jsonb,1,COALESCE(p.created_at,now()),COALESCE(r.updated_at,p.created_at,now())
FROM warehouse.properties p CROSS JOIN (VALUES
('gates_ramps','Ворота и рампы','["Проверить механизм подъема","Смазать направляющие","Проверить датчики безопасности","Тестовый подъем/опускание","Фото результата"]'::jsonb,true),
('electrical','Электрика','["Обесточить участок","Проверить щит/автомат","Устранить неисправность","Проверить нагрузку","Фото результата"]'::jsonb,true),
('plumbing','Водоснабжение','["Локализовать течь/засор","Перекрыть участок при необходимости","Выполнить ремонт","Проверить давление/слив","Фото результата"]'::jsonb,true),
('heating','Отопление','["Снять показания температуры","Проверить узел отопления/холода","Настроить режим","Повторный замер","Фото/акт результата"]'::jsonb,true),
('security','Охрана','["Проверить устройство доступа","Проверить журнал событий","Восстановить доступ/камеру","Тест с арендатором"]'::jsonb,true),
('territory','Территория','["Осмотреть участок","Оградить опасную зону","Назначить подрядчика/работу","Проверить результат"]'::jsonb,true),
('loading_equipment','Погрузочное оборудование','["Остановить оборудование","Диагностика узла","Ремонт/замена","Тест под нагрузкой","Фото результата"]'::jsonb,true),
('ventilation','Вентиляция','["Проверить вентиляционный узел","Замерить воздухообмен/шум","Очистить/настроить","Повторная проверка"]'::jsonb,true),
('maintenance','Техническое обслуживание','["Осмотр места","Фото до работ","Назначить исполнителя","Выполнить работы","Фото после работ"]'::jsonb,true),
('billing','Расчёты','["Проверить начисление","Сверить договор","Согласовать с арендатором","Закрыть обращение"]'::jsonb,false),
('access','Доступ','["Проверить права доступа","Выдать пропуск/ключ","Подтвердить доступ с арендатором"]'::jsonb,true),
('damage','Повреждения','["Зафиксировать повреждение","Фото до работ","Оценить риск","Назначить ремонт","Фото после работ"]'::jsonb,true),
('cleaning','Уборка','["Осмотр зоны","Назначить подрядчика","Проверить качество уборки"]'::jsonb,true),
('other','Другое','["Уточнить детали","Назначить ответственного","Подтвердить результат"]'::jsonb,false)
) c(category,title,checklist,technical)
LEFT JOIN warehouse.dispatch_rules r ON r.property_id=p.id AND r.category=c.category AND r.active;

-- Historical tickets keep their original terms and deadlines. Only new
-- creation resolves a catalog policy; no retrospective invented SLA facts.
ALTER TABLE warehouse.tickets ADD COLUMN ticket_type_id text REFERENCES warehouse.ticket_types(id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE warehouse.tickets ADD COLUMN ticket_type_snapshot jsonb CHECK (ticket_type_snapshot IS NULL OR jsonb_typeof(ticket_type_snapshot)='object');
ALTER TABLE warehouse.tickets ADD COLUMN custom_fields jsonb CHECK (custom_fields IS NULL OR jsonb_typeof(custom_fields)='object');
ALTER TABLE warehouse.tickets ADD COLUMN preferred_visit jsonb CHECK (preferred_visit IS NULL OR jsonb_typeof(preferred_visit)='object');
CREATE INDEX tickets_ticket_type ON warehouse.tickets(ticket_type_id);
