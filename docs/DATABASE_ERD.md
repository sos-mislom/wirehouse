# Реляционная схема bytrix

Сгенерировано `node scripts/generate-openapi.mjs` из **зарегистрированных** SQL-миграций и текущего отображения бизнес-таблиц. Это схема исходников данного выпуска, а не утверждение о применённых миграциях production. Данные, контакты, хеши паролей и значения секретов не читаются.

86 таблиц; 71 входят в бизнес-проекцию; 203 внешних ключей; 40 зарегистрированных миграций. Составные FK сохранены отдельными связями. Полиморфные `entity_type/entity_id`, `external_links.local_id` и JSONB не изображаются как физические FK: их целостность проверяется доменной логикой. Индексы, CHECK, exclusion constraints и триггеры остаются в SQL, диаграммы их не заменяют.

SQL-only таблицы сессий, refresh-хешей, устройств push и командных квитанций не входят в общий business snapshot. Приватные authentication receipts содержат ciphertext; refresh-токены — только хеши.

## Объекты и аренда

Внешние сущности показаны только ключами; полный список полей находится в своём разделе.

```mermaid
erDiagram
  billing_invoices {
    text id PK
    text lease_id FK
    text tenant_id FK
    text unit_id FK
    text period
    text status
    numeric rent_amount
    numeric variable_amount
    numeric total_amount
    date due_date
    timestamptz created_at
    timestamptz updated_at
    bigint _sequence
  }
  billing_payments {
    text id PK
    text invoice_id FK
    text tenant_id FK
    text method
    text reference
    numeric amount
    date paid_at
    timestamptz created_at
    bigint _sequence
  }
  buildings {
    text id PK
    text property_id FK
    text name
    timestamptz created_at
    timestamptz updated_at
    bigint _sequence
  }
  entrances {
    text id PK
    text property_id FK
    text building_id FK
    text name
    timestamptz created_at
    timestamptz updated_at
    bigint _sequence
  }
  floor_plans {
    text id PK
    text property_id FK
    text name
    text created_by FK
    text image
    jsonb markers
    timestamptz created_at
    timestamptz updated_at
    bigint _sequence
    text floor_id FK
    text kind
    text source_name
    jsonb geometry
    jsonb layers
    integer version
    text building_id FK
    boolean is_default
  }
  floors {
    text id PK
    text property_id FK
    text entrance_id FK
    text name
    integer number
    timestamptz created_at
    timestamptz updated_at
    bigint _sequence
  }
  lease_documents {
    text id PK
    text lease_id FK
    text file_name
    text stored_name
    text document_category
    text mime_type
    text uploaded_by FK
    text uploaded_by_name
    integer size_bytes
    timestamptz created_at
    bigint _sequence
  }
  lease_followups {
    text lease_id PK,FK
    text status
    text note
    text updated_by FK
    integer version
    timestamptz updated_at
    bigint _sequence
  }
  leases {
    text id PK
    text tenant_id FK
    text unit_id FK
    text contract_number
    text stage
    date start_date
    date end_date
    numeric rate_per_sqm
    numeric deposit
    numeric indexation_pct
    timestamptz created_at
    timestamptz updated_at
    bigint _sequence
  }
  meter_readings {
    text id PK
    text unit_id FK
    text tenant_id FK
    text period
    text meter_type
    text status
    numeric value
    numeric previous_value
    numeric tariff_rate
    numeric consumption
    numeric charge_amount
    timestamptz recorded_at
    timestamptz created_at
    timestamptz updated_at
    bigint _sequence
  }
  properties {
    text id PK
    text name
    text address
    text warehouse_class
    text description
    numeric total_area
    numeric rentable_area
    timestamptz created_at
    timestamptz updated_at
    bigint _sequence
  }
  tenant_note_attachments {
    text id PK
    text note_id FK
    text tenant_id FK
    text file_name
    text stored_name
    text mime_type
    text uploaded_by FK
    text uploaded_by_name
    integer size_bytes
    timestamptz created_at
    bigint _sequence
  }
  tenant_notes {
    text id PK
    text tenant_id FK
    text title
    text content
    text author_id FK
    text author_name
    timestamptz created_at
    timestamptz updated_at
    bigint _sequence
  }
  tenants {
    text id PK
    text name
    text inn
    text contact_name
    text phone
    text email
    text risk_level
    text status
    timestamptz created_at
    timestamptz updated_at
    bigint _sequence
  }
  units {
    text id PK
    text property_id FK
    text number
    text building
    text entrance
    text photo_url
    text type
    text status
    text temperature_regime
    numeric area
    numeric ceiling_height
    numeric plan_x
    numeric plan_y
    integer floor
    integer has_ramp
    integer has_gate
    timestamptz created_at
    timestamptz updated_at
    bigint _sequence
    text floor_id FK
  }
  users {
    text id PK
  }
  leases ||--o{ billing_invoices : "lease_id"
  tenants ||--o{ billing_invoices : "tenant_id"
  units ||--o{ billing_invoices : "unit_id"
  billing_invoices ||--o{ billing_payments : "invoice_id"
  tenants ||--o{ billing_payments : "tenant_id"
  properties ||--o{ buildings : "property_id"
  buildings ||--o{ entrances : "building_id + property_id"
  buildings ||--o{ entrances : "building_id"
  properties ||--o{ entrances : "property_id"
  buildings |o--o{ floor_plans : "building_id + property_id"
  users |o--o{ floor_plans : "created_by"
  floors |o--o{ floor_plans : "floor_id + property_id"
  floors |o--o{ floor_plans : "floor_id"
  properties ||--o{ floor_plans : "property_id"
  entrances ||--o{ floors : "entrance_id + property_id"
  entrances ||--o{ floors : "entrance_id"
  properties ||--o{ floors : "property_id"
  leases ||--o{ lease_documents : "lease_id"
  users |o--o{ lease_documents : "uploaded_by"
  leases ||--o{ lease_followups : "lease_id"
  users |o--o{ lease_followups : "updated_by"
  tenants ||--o{ leases : "tenant_id"
  units ||--o{ leases : "unit_id"
  tenants ||--o{ meter_readings : "tenant_id"
  units ||--o{ meter_readings : "unit_id"
  tenant_notes ||--o{ tenant_note_attachments : "note_id"
  tenants ||--o{ tenant_note_attachments : "tenant_id"
  users |o--o{ tenant_note_attachments : "uploaded_by"
  users |o--o{ tenant_notes : "author_id"
  tenants ||--o{ tenant_notes : "tenant_id"
  floors ||--o{ units : "floor_id + property_id"
  floors ||--o{ units : "floor_id"
  properties ||--o{ units : "property_id"
```

## Заявки и эксплуатация

Внешние сущности показаны только ключами; полный список полей находится в своём разделе.

```mermaid
erDiagram
  announcements {
    text id PK
    text property_id FK
    text name
    text created_by FK
    text content
    text tone
    text audience
    boolean published
    date expires_at
    timestamptz created_at
    timestamptz updated_at
    bigint _sequence
    jsonb filters
    jsonb recipient_ids
    integer publication_revision
    timestamptz published_at
  }
  contractors {
    text id PK
    text property_id FK
    text name
    text inn
    text contact
    boolean active
    timestamptz created_at
    timestamptz updated_at
    bigint _sequence
  }
  dispatch_rules {
    bigint _sequence
    text id PK
    text property_id FK
    text category
    text team_id FK
    text reviewer_id FK
    boolean active
    timestamptz created_at
    timestamptz updated_at
  }
  equipment {
    text id PK
    text property_id FK
    text name
    text created_by FK
    text unit_id FK
    text responsible_id FK
    text type
    text serial_number
    text specifications
    text photo_url
    text status
    numeric cost
    date warranty_until
    timestamptz created_at
    timestamptz updated_at
    bigint _sequence
    text zone_id FK
    text system_id FK
  }
  equipment_zones {
    bigint _sequence
    text id PK
    text property_id FK
    text building_id FK
    text name
    text description
    boolean active
    text created_by FK
    timestamptz created_at
    timestamptz updated_at
  }
  estimates {
    text id PK
    text property_id FK
    text ticket_id FK
    text contractor_id FK
    text status
    text name
    text created_by FK
    text submitted_by FK
    text approved_by FK
    text rejection_reason
    integer version
    jsonb lines
    numeric total
    timestamptz created_at
    timestamptz updated_at
    timestamptz approved_at
    bigint _sequence
  }
  maintenance_changes {
    bigint _sequence
    text id PK
    text ticket_id FK
    text actor_id FK
    text reason
    text remark
    timestamptz from_date
    timestamptz to_date
    timestamptz created_at
  }
  maintenance_plans {
    text id PK
    text property_id FK
    text name
    text created_by FK
    text unit_id FK
    text responsible_id FK
    text equipment_id FK
    text instructions
    date next_date
    boolean active
    jsonb checklist
    timestamptz created_at
    timestamptz updated_at
    bigint _sequence
    text template_id FK
    text recurrence
    integer interval_count
    integer anchor_day
    integer template_version
    integer lead_days
    date end_date
    text import_key
    integer plan_year
    numeric quantity
    text responsible_team_id FK
    numeric norm_hours
    text materials
    text qualification
    text service_id FK
  }
  maintenance_templates {
    text id PK
    text property_id FK
    text name
    text instructions
    integer version
    jsonb checklist
    timestamptz created_at
    timestamptz updated_at
    bigint _sequence
  }
  materials {
    text id PK
    text property_id FK
    text name
    text unit
    numeric price
    boolean active
    timestamptz created_at
    timestamptz updated_at
    bigint _sequence
  }
  operating_expenses {
    text id PK
    text property_id FK
    text name
    text created_by FK
    text category
    text note
    numeric amount
    date date
    timestamptz created_at
    timestamptz updated_at
    bigint _sequence
    text service_id FK
    text cost_article
    text period
  }
  service_acts {
    text id PK
    text property_id FK
    text estimate_id FK
    text ticket_id FK
    text number
    text issued_by FK
    integer estimate_version
    jsonb snapshot
    numeric total
    date date
    timestamptz created_at
    bigint _sequence
  }
  service_catalog {
    text id PK
    text property_id FK
    text name
    text created_by FK
    text description
    text specialty
    boolean paid
    boolean active
    numeric hourly_rate
    numeric base_price
    timestamptz created_at
    timestamptz updated_at
    bigint _sequence
    text code
    text parent_id FK
    text unit
  }
  service_teams {
    bigint _sequence
    text id PK
    text property_id FK
    text name
    jsonb member_ids
    boolean active
    timestamptz created_at
    timestamptz updated_at
  }
  ticket_attachments {
    text id PK
    text ticket_id FK
    text file_name
    text stored_name
    text mime_type
    text media_type
    text note
    text uploaded_by FK
    text uploaded_by_name
    integer size_bytes
    timestamptz created_at
    bigint _sequence
  }
  ticket_comments {
    text id PK
    text ticket_id FK
    text author_id FK
    text source_channel
    text content
    timestamptz created_at
    bigint _sequence
    text audience
  }
  ticket_decisions {
    bigint _sequence
    text id PK
    text ticket_id FK
    text action
    text actor_id FK
    text reason
    integer terms_version
    integer result_version
    jsonb snapshot
    timestamptz created_at
  }
  ticket_history {
    text id PK
    text ticket_id FK
    text type
    text from_status
    text to_status
    text reason
    text created_by FK
    timestamptz created_at
    bigint _sequence
  }
  ticket_sla_escalations {
    bigint _sequence
    text id PK
    text ticket_id FK
    text key
    text clock
    timestamptz due_at
    timestamptz created_at
  }
  ticket_sla_tracks {
    bigint _sequence
    text ticket_id PK,FK
    timestamptz reaction_base_due_at
    timestamptz completion_base_due_at
    timestamptz reacted_at
    timestamptz completed_at
    timestamptz closed_at
    jsonb pauses
    timestamptz updated_at
  }
  ticket_types {
    bigint _sequence
    text id PK
    text property_id FK
    text title
    text base_category
    boolean active
    boolean is_default
    text team_id FK
    text reviewer_id FK
    boolean paid
    boolean require_before_photo
    boolean require_after_photo
    boolean require_initial_photo
    jsonb required_fields
    jsonb checklist
    jsonb fields
    jsonb sla
    integer version
    timestamptz created_at
    timestamptz updated_at
    text default_group
  }
  ticket_workflows {
    bigint _sequence
    text ticket_id PK,FK
    text account_id FK
    text acceptance_by FK
    text state
    text pause_reason
    text approval_by FK
    boolean paid
    boolean require_before_photo
    boolean require_after_photo
    integer terms_version
    integer approved_version
    integer result_version
    numeric amount
    timestamptz updated_at
    text estimate_id FK
    text team_id FK
    text reviewer_id FK
  }
  tickets {
    text id PK
    text number
    text unit_id FK
    text property_id FK
    text tenant_id FK
    text created_by FK
    text assigned_to FK
    text category
    text priority
    text status
    text source_channel
    text title
    text description
    text equipment_id FK
    text service_id FK
    text lease_id FK
    text maintenance_plan_id FK
    numeric sla_hours
    timestamptz sla_due_at
    timestamptz created_at
    timestamptz updated_at
    timestamptz resolved_at
    timestamptz closed_at
    date maintenance_date
    jsonb work_logs
    jsonb checklist_items
    bigint _sequence
    text ticket_type_id FK
    jsonb ticket_type_snapshot
    jsonb custom_fields
    jsonb preferred_visit
    text parent_ticket_id FK
    text parent_relation
    text maintenance_service_id FK
  }
  buildings {
    text id PK
  }
  engineering_systems {
    text id PK
  }
  leases {
    text id PK
  }
  personal_accounts {
    text id PK
  }
  properties {
    text id PK
  }
  tenants {
    text id PK
  }
  units {
    text id PK
  }
  users {
    text id PK
  }
  users |o--o{ announcements : "created_by"
  properties ||--o{ announcements : "property_id"
  properties ||--o{ contractors : "property_id"
  properties ||--o{ dispatch_rules : "property_id"
  users ||--o{ dispatch_rules : "reviewer_id"
  service_teams ||--o{ dispatch_rules : "team_id"
  buildings |o--o{ equipment_zones : "building_id"
  users |o--o{ equipment_zones : "created_by"
  properties ||--o{ equipment_zones : "property_id"
  users |o--o{ equipment : "created_by"
  properties ||--o{ equipment : "property_id"
  users |o--o{ equipment : "responsible_id"
  engineering_systems |o--o{ equipment : "system_id"
  units |o--o{ equipment : "unit_id"
  equipment_zones |o--o{ equipment : "zone_id"
  users |o--o{ estimates : "approved_by"
  contractors |o--o{ estimates : "contractor_id"
  users |o--o{ estimates : "created_by"
  properties ||--o{ estimates : "property_id"
  users |o--o{ estimates : "submitted_by"
  tickets ||--o{ estimates : "ticket_id"
  users ||--o{ maintenance_changes : "actor_id"
  tickets ||--o{ maintenance_changes : "ticket_id"
  users |o--o{ maintenance_plans : "created_by"
  equipment |o--o{ maintenance_plans : "equipment_id"
  properties ||--o{ maintenance_plans : "property_id"
  users |o--o{ maintenance_plans : "responsible_id"
  service_teams |o--o{ maintenance_plans : "responsible_team_id"
  service_catalog |o--o{ maintenance_plans : "service_id + property_id"
  maintenance_templates |o--o{ maintenance_plans : "template_id"
  units ||--o{ maintenance_plans : "unit_id"
  properties ||--o{ maintenance_templates : "property_id"
  properties ||--o{ materials : "property_id"
  users |o--o{ operating_expenses : "created_by"
  properties ||--o{ operating_expenses : "property_id"
  service_catalog |o--o{ operating_expenses : "service_id + property_id"
  estimates ||--o{ service_acts : "estimate_id"
  users |o--o{ service_acts : "issued_by"
  properties ||--o{ service_acts : "property_id"
  tickets ||--o{ service_acts : "ticket_id"
  users |o--o{ service_catalog : "created_by"
  service_catalog |o--o{ service_catalog : "parent_id + property_id"
  properties ||--o{ service_catalog : "property_id"
  properties ||--o{ service_teams : "property_id"
  tickets ||--o{ ticket_attachments : "ticket_id"
  users |o--o{ ticket_attachments : "uploaded_by"
  users ||--o{ ticket_comments : "author_id"
  tickets ||--o{ ticket_comments : "ticket_id"
  users ||--o{ ticket_decisions : "actor_id"
  tickets ||--o{ ticket_decisions : "ticket_id"
  users |o--o{ ticket_history : "created_by"
  tickets ||--o{ ticket_history : "ticket_id"
  tickets ||--o{ ticket_sla_escalations : "ticket_id"
  tickets ||--o{ ticket_sla_tracks : "ticket_id"
  properties ||--o{ ticket_types : "property_id"
  users |o--o{ ticket_types : "reviewer_id"
  service_teams |o--o{ ticket_types : "team_id"
  users |o--o{ ticket_workflows : "acceptance_by"
  personal_accounts |o--o{ ticket_workflows : "account_id"
  users |o--o{ ticket_workflows : "approval_by"
  estimates |o--o{ ticket_workflows : "estimate_id"
  users |o--o{ ticket_workflows : "reviewer_id"
  service_teams |o--o{ ticket_workflows : "team_id"
  tickets ||--o{ ticket_workflows : "ticket_id"
  users |o--o{ tickets : "assigned_to"
  users |o--o{ tickets : "created_by"
  equipment |o--o{ tickets : "equipment_id"
  leases |o--o{ tickets : "lease_id"
  maintenance_plans |o--o{ tickets : "maintenance_plan_id"
  service_catalog |o--o{ tickets : "maintenance_service_id + property_id"
  tickets |o--o{ tickets : "parent_ticket_id"
  properties ||--o{ tickets : "property_id"
  service_catalog |o--o{ tickets : "service_id"
  tenants |o--o{ tickets : "tenant_id"
  ticket_types |o--o{ tickets : "ticket_type_id"
  units ||--o{ tickets : "unit_id"
```

## Учёт, показания и обмен

Внешние сущности показаны только ключами; полный список полей находится в своём разделе.

```mermaid
erDiagram
  account_statements {
    bigint _sequence
    text id PK
    text source_id FK
    text account_id FK
    text external_id
    text period
    numeric opening
    numeric charged
    numeric paid
    numeric closing
    integer version
    jsonb lines
    timestamptz as_of
    timestamptz updated_at
  }
  accounting_sources {
    bigint _sequence
    text id PK
    text name
    text environment
    text token_hash
    text created_by FK
    boolean active
    timestamptz created_at
    timestamptz updated_at
    text last_error
    text last_run_id
    timestamptz last_seen_at
    timestamptz last_successful_at
  }
  exchange_inbox {
    bigint _sequence
    text id PK
    text source_id FK
    text message_id
    text kind
    text payload_hash
    text status
    text error
    text correlation_id
    jsonb payload
    jsonb result
    integer attempts
    timestamptz created_at
    timestamptz updated_at
    timestamptz next_attempt_at
  }
  exchange_outbox {
    bigint _sequence
    text id PK
    text source_id FK
    text message_id
    text kind
    text payload_hash
    text status
    text error
    text correlation_id
    jsonb payload
    jsonb result
    integer attempts
    timestamptz created_at
    timestamptz updated_at
    timestamptz next_attempt_at
  }
  external_links {
    bigint _sequence
    text id PK
    text source_id FK
    text entity_type
    text external_id
    text local_id
    integer version
    timestamptz updated_at
    text payload_hash
    text sync_mode
    jsonb source_snapshot
    text master_entity_type
    text master_local_id
    boolean source_deleted
    timestamptz source_deleted_at
  }
  meters {
    text id PK
    text property_id FK
    text name
    text created_by FK
    text unit_id FK
    text responsible_id FK
    text scope
    text resource
    text serial_number
    numeric tariff
    numeric initial_value
    boolean active
    timestamptz created_at
    timestamptz updated_at
    bigint _sequence
    date commissioned_on
    numeric coefficient
    integer digits
    integer decimal_places
    numeric max_consumption
  }
  personal_accounts {
    bigint _sequence
    text id PK
    text source_id FK
    text external_id
    text lease_id FK
    text number
    text status
    text property_id FK
    date valid_from
    date valid_to
    timestamptz created_at
    timestamptz updated_at
  }
  reading_periods {
    bigint _sequence
    text id PK
    text property_id FK
    text name
    text created_by FK
    boolean photo_required
    numeric threshold_percent
    date starts_on
    date ends_on
    timestamptz created_at
    timestamptz updated_at
  }
  reading_submissions {
    bigint _sequence
    text id PK
    text meter_id FK
    text property_id FK
    text account_id FK
    text period_id FK
    text submitted_by FK
    text reviewed_by FK
    text status
    text reason
    text photo_document_id FK
    text source_id FK
    text outbox_id FK
    numeric value
    numeric previous
    boolean anomaly
    timestamptz created_at
    timestamptz updated_at
    timestamptz reviewed_at
    jsonb meter_specification
  }
  resource_readings {
    text id PK
    text meter_id FK
    text property_id FK
    text period
    text created_by FK
    numeric previous
    numeric value
    numeric consumption
    numeric tariff
    numeric amount
    numeric unallocated
    jsonb allocations
    timestamptz created_at
    bigint _sequence
    numeric coefficient
    numeric raw_consumption
  }
  entity_documents {
    text id PK
  }
  leases {
    text id PK
  }
  properties {
    text id PK
  }
  units {
    text id PK
  }
  users {
    text id PK
  }
  personal_accounts ||--o{ account_statements : "account_id"
  accounting_sources ||--o{ account_statements : "source_id"
  users |o--o{ accounting_sources : "created_by"
  accounting_sources ||--o{ exchange_inbox : "source_id"
  accounting_sources ||--o{ exchange_outbox : "source_id"
  accounting_sources ||--o{ external_links : "source_id"
  users |o--o{ meters : "created_by"
  properties ||--o{ meters : "property_id"
  users |o--o{ meters : "responsible_id"
  units |o--o{ meters : "unit_id"
  leases ||--o{ personal_accounts : "lease_id"
  properties ||--o{ personal_accounts : "property_id"
  accounting_sources ||--o{ personal_accounts : "source_id"
  users |o--o{ reading_periods : "created_by"
  properties ||--o{ reading_periods : "property_id"
  personal_accounts |o--o{ reading_submissions : "account_id"
  meters ||--o{ reading_submissions : "meter_id"
  exchange_outbox |o--o{ reading_submissions : "outbox_id"
  reading_periods ||--o{ reading_submissions : "period_id"
  entity_documents |o--o{ reading_submissions : "photo_document_id"
  properties ||--o{ reading_submissions : "property_id"
  users |o--o{ reading_submissions : "reviewed_by"
  accounting_sources |o--o{ reading_submissions : "source_id"
  users ||--o{ reading_submissions : "submitted_by"
  users |o--o{ resource_readings : "created_by"
  meters ||--o{ resource_readings : "meter_id"
  properties ||--o{ resource_readings : "property_id"
```

## Доступ, уведомления и служебные данные

Внешние сущности показаны только ключами; полный список полей находится в своём разделе.

```mermaid
erDiagram
  audit_log {
    text id PK
    text actor_id
    text actor_name
    text action
    text entity_type
    text entity_id
    jsonb changes
    timestamptz created_at
    bigint _sequence
  }
  auth_challenges {
    text key PK
    text namespace PK
    jsonb value
    timestamptz expires_at
    bigint _sequence
  }
  auth_device_blocks {
    text user_id PK,FK
    text device_hash PK
    timestamptz blocked_at
  }
  auth_mfa_counters {
    text user_id PK,FK
    text secret_hash PK
    bigint last_counter
  }
  auth_rate_limits {
    text namespace PK
    text bucket_key PK
    integer count
    timestamptz window_ends_at
  }
  auth_refresh_receipts {
    text session_id PK,FK
    text rotation_id PK
    text token_hash
    text response_ciphertext
    timestamptz expires_at
  }
  auth_refresh_tokens {
    text token_hash PK
    text session_id FK
    timestamptz created_at
    timestamptz expires_at
    timestamptz used_at
    text replaced_by_hash
  }
  auth_sessions {
    text id PK
    text user_id FK
    text transport
    text device_hash
    text device_label
    timestamptz created_at
    timestamptz last_seen_at
    timestamptz expires_at
    timestamptz mfa_verified_at
    timestamptz revoked_at
    text revoke_reason
    inet last_ip
    text device_kind
    text browser_signature
  }
  background_job_runs {
    uuid id PK
    text job_name FK
    text status
    timestamptz started_at
    timestamptz finished_at
    text error_code
  }
  background_jobs {
    text name PK
    text status
    uuid run_id
    timestamptz last_started_at
    timestamptz last_success_at
    timestamptz last_failure_at
    text last_failure_code
    timestamptz heartbeat_at
    timestamptz lease_until
    integer consecutive_failures
    bigint skipped_count
    timestamptz last_skipped_at
  }
  bot_link_codes {
    text hash PK
    text user_id FK
    text phone
    text channel
    timestamptz expires_at
    bigint _sequence
  }
  client_diagnostics {
    text id PK
    text user_id FK
    text auth_session_id FK
    text kind
    text platform
    text release_version
    text request_id
    text trace_id
    timestamptz created_at
  }
  document_links {
    bigint _sequence
    text id PK
    text document_id FK
    text entity_type
    text entity_id
    text phase
    integer revision
    timestamptz created_at
  }
  engineering_systems {
    bigint _sequence
    text id PK
    text property_id FK
    text unit_id FK
    text zone_id FK
    text name
    text description
    boolean active
    text created_by FK
    timestamptz created_at
    timestamptz updated_at
  }
  entity_documents {
    bigint _sequence
    text id PK
    text property_id FK
    text name
    text category
    text stored_name
    text storage_kind
    text mime_type
    text url
    text uploaded_by FK
    integer size_bytes
    timestamptz created_at
    timestamptz updated_at
    text family_id
    integer version
    text previous_version_id FK
    text version_reason
    text source
    text source_id FK
    text source_external_id
    integer source_version
    text access_level
    text sha256
    timestamptz captured_at
    text external_key
    text capture_local_time
    text source_payload_hash
    date issued_on
  }
  handover_defects {
    text id PK
    text inspection_id FK
    text title
    text description
    text checklist_item_id
    text status
    text responsible_id FK
    text ticket_id FK
    text created_by FK
    text request_id
    text request_hash
    timestamptz due_at
    timestamptz resolved_at
    text resolved_by FK
    timestamptz verified_at
    text verified_by FK
    timestamptz created_at
    timestamptz updated_at
    bigint _sequence
  }
  handover_documents {
    text id PK
    text inspection_id FK
    text defect_id FK
    text document_id FK
    integer document_version FK
    text purpose
    jsonb snapshot
    text linked_by FK
    timestamptz created_at
    bigint _sequence
  }
  handover_events {
    text id PK
    text inspection_id FK
    text defect_id FK
    text actor_id FK
    text actor_name
    text type
    text reason
    integer revision
    jsonb changes
    timestamptz occurred_at
    timestamptz created_at
    bigint _sequence
  }
  handover_inspections {
    text id PK
    text property_id FK
    text unit_id FK
    text lease_id FK
    text title
    text status
    text created_by FK
    text request_id
    text request_hash
    integer revision
    jsonb participant_ids
    jsonb checklist
    jsonb act_snapshot
    timestamptz planned_at
    timestamptz inspected_at
    timestamptz corrected_at
    timestamptz signed_at
    text signed_by FK
    timestamptz keys_transferred_at
    text keys_transferred_by FK
    text keys_comment
    timestamptz created_at
    timestamptz updated_at
    bigint _sequence
  }
  idempotency_keys {
    text scope PK
    text key PK
    text request_hash
    integer status
    jsonb headers
    text body
    timestamptz created_at
  }
  import_approvals {
    text id PK
    text template_id
    text file_name
    text mode
    text content_base64
    text requested_by FK
    text requested_by_name
    text status
    text decided_by FK
    text batch_id FK
    jsonb summary
    jsonb rows
    jsonb report
    timestamptz created_at
    timestamptz decided_at
    bigint _sequence
  }
  import_batches {
    text id PK
    text template_id
    text file_name
    text mode
    text created_by FK
    text created_by_name
    text status
    text rollback_error
    text rolled_back_by FK
    jsonb summary
    jsonb rows
    jsonb operations
    timestamptz created_at
    timestamptz rolled_back_at
    bigint _sequence
  }
  integration_circuits {
    bigint _sequence
    text id PK
    text service
    text scope_key
    text source_id FK
    text state
    text last_error_code
    text failure_token
    integer failure_count
    integer failure_threshold
    integer reset_after_ms
    integer timeout_ms
    integer heartbeat_timeout_ms
    integer version
    timestamptz opened_at
    timestamptz next_probe_at
    timestamptz half_open_at
    timestamptz last_failure_at
    timestamptz last_success_at
    timestamptz updated_at
  }
  integration_reports {
    bigint _sequence
    text id PK
    text source_id FK
    text kind
    text run_id
    text status
    text payload_hash
    text created_by FK
    jsonb report
    timestamptz created_at
  }
  notification_attempts {
    bigint _sequence
    text id PK
    text delivery_id FK
    integer attempt_no
    text status
    text error_code
    jsonb outcomes
    timestamptz created_at
    timestamptz finished_at
  }
  notification_deliveries {
    text id PK
    text notification_id FK
    text channel
    text recipient_user_id FK
    text recipient_email
    text status
    text external_message_id
    text error
    integer attempts
    timestamptz read_at
    timestamptz delivered_at
    timestamptz created_at
    timestamptz updated_at
    bigint _sequence
  }
  notification_events {
    text id PK
    text type
    text title
    text message
    text tone
    text entity_type
    text entity_id
    text property_id FK
    text tenant_id FK
    text created_by FK
    timestamptz created_at
    bigint _sequence
    text dedupe_key
    text audience
    text comment_id FK
  }
  notification_preferences {
    bigint _sequence
    text user_id PK,FK
    text category PK
    boolean push
    boolean email
    timestamptz updated_at
  }
  notification_reads {
    text user_id PK,FK
    text notification_id PK
    text version
    timestamptz read_at
    bigint _sequence
  }
  operational_incidents {
    text id PK
    text incident_key
    text service
    text severity
    text state
    numeric value
    numeric threshold
    timestamptz opened_at
    timestamptz last_seen_at
    timestamptz resolved_at
    integer occurrences
  }
  otp_bindings {
    text id PK
    text channel
    text phone
    text tenant_id FK
    text user_id FK
    text recipient_id
    text display_name
    timestamptz created_at
    timestamptz updated_at
    bigint _sequence
  }
  password_resets {
    text id PK
    text user_id FK
    text code_hash
    integer attempts
    timestamptz expires_at
    timestamptz consumed_at
    timestamptz created_at
    bigint _sequence
  }
  push_devices {
    text token PK
    text user_id FK
    text platform
    timestamptz created_at
    timestamptz updated_at
    text auth_session_id FK
  }
  realtime_state {
    boolean id PK
    uuid epoch
    bigint revision
  }
  schema_migrations {
    text name PK
    text checksum
    timestamptz applied_at
  }
  storage_control {
    boolean id PK
    timestamptz migrated_at
    jsonb migration_counts
  }
  user_assignments {
    bigint _sequence
    text id PK
    text user_id FK
    text business_role
    text scope_type
    text scope_id
    text origin
    text reason
    text created_by FK
    text revoked_by FK
    jsonb permissions
    date valid_from
    date valid_to
    boolean retain_history
    timestamptz created_at
    timestamptz updated_at
    timestamptz revoked_at
  }
  users {
    text id PK
    text email
    text phone
    text password_hash
    text full_name
    text role
    text property_id FK
    text tenant_id FK
    text totp_secret
    text totp_pending_secret
    text specialty
    integer is_active
    integer totp_enabled
    timestamptz created_at
    timestamptz last_login_at
    timestamptz updated_at
    bigint _sequence
    jsonb permissions
  }
  accounting_sources {
    text id PK
  }
  equipment_zones {
    text id PK
  }
  leases {
    text id PK
  }
  properties {
    text id PK
  }
  tenants {
    text id PK
  }
  ticket_comments {
    text id PK
  }
  tickets {
    text id PK
  }
  units {
    text id PK
  }
  users ||--o{ auth_device_blocks : "user_id"
  users ||--o{ auth_mfa_counters : "user_id"
  auth_sessions ||--o{ auth_refresh_receipts : "session_id"
  auth_sessions ||--o{ auth_refresh_tokens : "session_id"
  users ||--o{ auth_sessions : "user_id"
  background_jobs ||--o{ background_job_runs : "job_name"
  users |o--o{ bot_link_codes : "user_id"
  auth_sessions |o--o{ client_diagnostics : "auth_session_id"
  users |o--o{ client_diagnostics : "user_id"
  entity_documents ||--o{ document_links : "document_id"
  users |o--o{ engineering_systems : "created_by"
  properties ||--o{ engineering_systems : "property_id"
  units |o--o{ engineering_systems : "unit_id"
  equipment_zones |o--o{ engineering_systems : "zone_id"
  entity_documents |o--o{ entity_documents : "previous_version_id"
  properties ||--o{ entity_documents : "property_id"
  accounting_sources |o--o{ entity_documents : "source_id"
  users |o--o{ entity_documents : "uploaded_by"
  users ||--o{ handover_defects : "created_by"
  handover_inspections ||--o{ handover_defects : "inspection_id"
  users |o--o{ handover_defects : "resolved_by"
  users |o--o{ handover_defects : "responsible_id"
  tickets |o--o{ handover_defects : "ticket_id"
  users |o--o{ handover_defects : "verified_by"
  handover_defects |o--o{ handover_documents : "defect_id"
  entity_documents ||--o{ handover_documents : "document_id + document_version"
  entity_documents ||--o{ handover_documents : "document_id"
  handover_inspections ||--o{ handover_documents : "inspection_id"
  users ||--o{ handover_documents : "linked_by"
  users ||--o{ handover_events : "actor_id"
  handover_defects |o--o{ handover_events : "defect_id"
  handover_inspections ||--o{ handover_events : "inspection_id"
  users ||--o{ handover_inspections : "created_by"
  users |o--o{ handover_inspections : "keys_transferred_by"
  leases ||--o{ handover_inspections : "lease_id + unit_id"
  leases ||--o{ handover_inspections : "lease_id"
  properties ||--o{ handover_inspections : "property_id"
  users |o--o{ handover_inspections : "signed_by"
  units ||--o{ handover_inspections : "unit_id + property_id"
  units ||--o{ handover_inspections : "unit_id"
  import_batches |o--o{ import_approvals : "batch_id"
  users |o--o{ import_approvals : "decided_by"
  users |o--o{ import_approvals : "requested_by"
  users |o--o{ import_batches : "created_by"
  users |o--o{ import_batches : "rolled_back_by"
  accounting_sources |o--o{ integration_circuits : "source_id"
  users |o--o{ integration_reports : "created_by"
  accounting_sources ||--o{ integration_reports : "source_id"
  notification_deliveries ||--o{ notification_attempts : "delivery_id"
  notification_events ||--o{ notification_deliveries : "notification_id"
  users |o--o{ notification_deliveries : "recipient_user_id"
  ticket_comments |o--o{ notification_events : "comment_id"
  users |o--o{ notification_events : "created_by"
  properties |o--o{ notification_events : "property_id"
  tenants |o--o{ notification_events : "tenant_id"
  users ||--o{ notification_preferences : "user_id"
  users ||--o{ notification_reads : "user_id"
  tenants |o--o{ otp_bindings : "tenant_id"
  users ||--o{ otp_bindings : "user_id"
  users ||--o{ password_resets : "user_id"
  auth_sessions |o--o{ push_devices : "auth_session_id"
  users ||--o{ push_devices : "user_id"
  users |o--o{ user_assignments : "created_by"
  users |o--o{ user_assignments : "revoked_by"
  users ||--o{ user_assignments : "user_id"
  properties |o--o{ users : "property_id"
  tenants |o--o{ users : "tenant_id"
```

## Источники

| Миграция | SHA-256 |
|---|---|
| 001-relational.sql | 1341f9c8e1e919b2f0cc658dba5ccc71f62e342eaeec71c893154d993623c345 |
| 002-remove-legacy-state.sql | 0a756ee1568dd5ff1fda708b72fa5ffd442d86a77b7ebcedac2d9bdd3d3eb094 |
| 003-operations-platform.sql | 662ee13846c822ea7a7ba8288e205a16b3b878a86e95b180833d48e5b521c929 |
| 004-maintenance-import.sql | ef29237fbd4a2531d969dc3dd2aebbf914a0d7e82ecb910958dc5de63e37c021 |
| 005-business-workflows.sql | 4299522eabc734224f760d8502e8d1032d2ef92c6563b489765df1bfb6fe4c85 |
| 006-context-assignments.sql | 48f3f4e54b88a1bd7592a27f4d9244425dd6c5143fe5a6605f8f657af8e485d8 |
| 007-existing-business-records.sql | f5490daf8e53648b48c4944298a18099dc3f1775d8847faac240ce189e2c7a4f |
| 008-work-estimate-binding.sql | ca1719736b5177b12e48ad9dfa126c4400bf3426f31e9106053ed95312cb0975 |
| 009-exchange-page-indexes.sql | 3a24e78b0bf62771f966d81df51f5fd8213237c6fd098b52d54600c2b48136bd |
| 010-realtime-state.sql | 090f5e8a86e38868ab41ecca2a81ea0a00a9bc62aaf7528a1e2fbd9f9ffeed9a |
| 011-catalog-import.sql | 8dfe17ba99e42441c7b25fc88ea4cf96053d2632720acce2fc13efd0e08a87ae |
| 012-accounting-contacts.sql | a5637e964c3e9e0b14a550b0100530d60dc80495eeea2914a731df153ba96197 |
| 013-accounting-status.sql | 75974260d1ae71bc11ad5769877ca1c21f940ad8a6c202714debe1bc69e8afda |
| 014-executor-refusal.sql | f58a130df52c335eb6ffdcad7a94ddcfd074f1507860c42f7eb3bc112ba70603 |
| 015-dispatch.sql | a7b59fcf3011e4c597d0e19044353e97ab55c740c9c3fe9f3092a7f9b5b576d2 |
| 016-default-building-plans.sql | ff753273eba94c5374bc05b165bd6b7ce6eb647cac5b60d8155ce9e66ca49e5b |
| 017-idempotency-keys.sql | a5d9e0b780e02fa2cb248c92d91c75ccf6ee2926f1fb6b29ebae79701d94a4c2 |
| 018-push-devices.sql | 2cb5fe55105afff6ceff6b5f63c9c9c38b9be98e1f938266e1b7790e5434fcd1 |
| 019-maintenance-planning.sql | b853fc1e9c6bf6beef2e10ec933a4baf144b55a3399b166874000501656789e6 |
| 020-notification-controls.sql | 13e5f77e41b847ee26ede86fee2a636686bfb32e6e2f10df8cd79a9b6a1b4001 |
| 021-accounting-link-authority.sql | 495a73c73c3f9cf0369ae456f29009fa9e2aed59394d7e12264db360c5de0c66 |
| 022-document-versions.sql | 816141bbcccc76df5ff443ec073071a761c9642bcb304ad43b95e538d8ddd092 |
| 023-ticket-comment-audience.sql | f6c67715d7dac6f7546b423f8fb9cd0394d254e9953e655d3450d7f06ea7879c |
| 024-auth-sessions.sql | c06241533b9bb7343684502dfbf2e5c4e4075506fb36082228f68d6e6c38996e |
| 025-meter-specifications.sql | 921251a7cecad548f4dea28b5c6b9fb762b7d90d2747937abaf4fd37172a77e3 |
| 026-push-auth-session.sql | 153d39dd66ab1c0030052bee01844142f0d20bb0ef9e2abfcb8994546fec0f8f |
| 027-ticket-catalog.sql | 5de685101bcdbd68fcdf470d7beb47809087561032f6fc836aab7e5639175f4a |
| 028-ticket-oversight.sql | 561efbbe595e3ea97dbcd23947ff690c651461cd3dff73cd9927e9083b2e71a7 |
| 029-announcement-segments.sql | 5d9abfc126ae0c532a92bb0a1e2dc37dd541d91d964fc3f2574ddb81e2ab2c17 |
| 030-equipment-hierarchy.sql | 4eab5415cedda0cb204f8d0bf8bc6b8964760febf1942ad19dd2f9936e8d163e |
| 031-operational-observability.sql | aff6eefc6c183cdb7de333d13b8bdd8a2b2d30db9c59fdca46aac3e7e4b72b42 |
| 032-background-jobs.sql | e0c1e50330164b831f19a30d4c295635798c2fb9fce62504a3309a69eccad5fb |
| 033-indexed-search.sql | d014a3db4a469b6fbcc1a43c94c51742975cd84d18803ba3aaade478c02cadd3 |
| 034-integration-operations.sql | fc2de7c37303b150e94ca5830a71300655b605fd74dece13a0d055e7b2a87a5f |
| 035-service-analytics.sql | 45550e9c95af24c7e4c7cb62296ed6a1a721c781182e8ed64db471489cbfcd5a |
| 036-handover.sql | 69b313385b6b6cba12afb26d3081ff106a7e99ce8b30eeea5c9046835f1448f4 |
| 037-maintenance-service.sql | a1be4ab68c4810a2601a7f8c84645ed495e6a65e569c7310c577a83ed03775a8 |
| 038-handover-protocol.sql | 4e02e7f52292117620500af408369deddfecf7e67145531bcefc81fb151a1eae |
| 039-audit-snapshot-indexes.sql | 4c01cfa91edf9c8b0946e38ce86b7019aa78f46ba4d7da1f86d22b6bea870220 |
| 040-auth-session-device-details.sql | 116cd1294c5975c3fe34b340ed5d2da3d88bba0998addcae516253b9e80e6f63 |

Текущие типы бизнес-колонок: `apps/api/src/persistence/schema.js` и `business-schema.js`. Физические SQL-only колонки и связи: зарегистрированные файлы из `migrate.js`. Артефакт полного машинного описания: [database-schema.json](api/database-schema.json).
