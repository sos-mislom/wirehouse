import { contentHash } from "./identity.mjs";

const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function nativeIdentityIndex(dataset, plan, checkpoint) {
  if (
    dataset.namespace !== plan.namespace ||
    dataset.namespace !== checkpoint.namespace ||
    !checkpoint.baseIdentityHash
  )
    throw Error("NATIVE_RECEIPT_SCOPE_MISMATCH");
  const byKey = new Map(plan.rows.map((row) => [row.key, row]));
  const completed = (key) => {
    const row = byKey.get(key),
      receipt = checkpoint.entries[key];
    if (
      !row ||
      !receipt ||
      !["created", "preserved"].includes(receipt.status) ||
      receipt.definitionHash !== contentHash(row) ||
      !uuid.test(receipt.nativeId)
    )
      throw Error(`VERIFIED_NATIVE_RECEIPT_REQUIRED:${key}`);
    return receipt.nativeId.toLowerCase();
  };
  const r = dataset.records;
  const sources = r.accountingSources.map((source) => ({
    logicalId: source.id,
    name: source.name,
    organizationId: source.organizationId,
    organizationNativeId: completed(
      `organization/${r.organizations.find((o) => o.id === source.organizationId).key}`,
    ),
  }));
  const sourceFor = (propertyId) =>
    sources.find(
      (source) =>
        source.organizationId ===
        r.properties.find((p) => p.id === propertyId)?.organizationId,
    );
  const entities = [];
  const add = (collection, row, nativeKey, source) =>
    entities.push({
      collection,
      logicalId: row.id,
      key: row.key,
      nativeId: completed(nativeKey),
      sourceLogicalId: source.logicalId,
    });
  for (const row of r.properties)
    add("properties", row, `property/${row.key}`, sourceFor(row.id));
  for (const row of r.units)
    add("units", row, `unit/${row.key}`, sourceFor(row.propertyId));
  for (const row of r.leases.filter(
    (lease) => lease.accountingMaster === "one_c",
  )) {
    const source = sourceFor(row.propertyId),
      party = r.tenants.find((tenant) => tenant.id === row.tenantId);
    add("leases", row, `contract/${row.key}`, source);
    if (
      !entities.some(
        (item) =>
          item.collection === "tenants" &&
          item.logicalId === party.id &&
          item.sourceLogicalId === source.logicalId,
      )
    )
      add("tenants", party, `counterparty/${party.key}`, source);
  }
  for (const row of r.accounts)
    entities.push({
      collection: "personal_accounts",
      logicalId: row.id,
      key: row.key,
      nativeId: row.externalId.toLowerCase(),
      sourceLogicalId: row.sourceId,
    });
  const connected = new Set(plan.meterMappings.map((item) => item.meter.id));
  for (const row of r.meters.filter((meter) => connected.has(meter.id)))
    add("meters", row, `meter/${row.key}`, sourceFor(row.propertyId));
  return {
    namespace: dataset.namespace,
    baseIdentityHash: checkpoint.baseIdentityHash,
    sources,
    entities,
    unconnectedMeters: r.meters
      .filter((meter) => !connected.has(meter.id))
      .map((meter) => meter.id),
  };
}

/** Exact source/base/native-GUID mapping; never merges parties by INN or labels. */
export function resolveImportedIdentities(
  index,
  state,
  sourceMappings,
  { allowMissing = false, environment = "test" } = {},
) {
  if (!["test", "production"].includes(environment)) throw Error("EXPLICIT_NATIVE_SOURCE_ENVIRONMENT_REQUIRED");
  const mapping = {},
    missing = [];
  const sourceByLogical = new Map(
    sourceMappings.map((source) => [source.sourceLogicalId, source]),
  );
  for (const expected of index.sources) {
    const mapped = sourceByLogical.get(expected.logicalId);
    if (
      !mapped ||
      mapped.baseIdentityHash !== index.baseIdentityHash ||
      mapped.organizationNativeId !== expected.organizationNativeId ||
      !state.accounting_sources.some(
        (source) =>
          source.id === mapped.sourceId && source.environment === environment,
      )
    )
      throw Error("SOURCE_NATIVE_IDENTITY_MISMATCH");
  }
  for (const entity of index.entities) {
    const sourceId = sourceByLogical.get(entity.sourceLogicalId).sourceId;
    const links = state.external_links.filter(
      (link) =>
        link.sourceId === sourceId &&
        link.entityType === entity.collection &&
        link.externalId.toLowerCase() === entity.nativeId,
    );
    if (links.length > 1) throw Error("DUPLICATE_IMPORTED_NATIVE_IDENTITY");
    const link = links[0];
    if (
      !link ||
      !state[entity.collection].some((row) => row.id === link.localId)
    ) {
      missing.push(entity);
      continue;
    }
    const key = `${entity.collection}/${entity.logicalId}`;
    if (mapping[key] && mapping[key] !== link.localId)
      throw Error("SHARED_NATIVE_PARTY_SPLIT");
    mapping[key] = link.localId;
  }
  if (!allowMissing && missing.length)
    throw Error(
      `NATIVE_IMPORT_NOT_COMPLETE:${missing.map((item) => item.collection + "/" + item.key).join(",")}`,
    );
  return { mapping, missing };
}

export function secondSourcePartyBindings(index, state, sourceMappings, { environment = "test" } = {}) {
  const source1 = sourceMappings.find(
    (item) => item.sourceLogicalId === index.sources[0].logicalId,
  );
  const source2 = sourceMappings.find(
    (item) => item.sourceLogicalId === index.sources[1].logicalId,
  );
  resolveImportedIdentities(index, state, sourceMappings, {
    allowMissing: true,
    environment,
  });
  return index.entities
    .filter(
      (item) =>
        item.collection === "tenants" &&
        item.sourceLogicalId === source2.sourceLogicalId,
    )
    .flatMap((item) => {
      const first = index.entities.find(
        (other) =>
          other.collection === "tenants" &&
          other.sourceLogicalId === source1.sourceLogicalId &&
          other.nativeId === item.nativeId,
      );
      if (!first) return [];
      const links = state.external_links.filter(
        (link) =>
          link.sourceId === source1.sourceId &&
          link.entityType === "tenants" &&
          link.externalId.toLowerCase() === item.nativeId,
      );
      if (
        links.length !== 1 ||
        !state.tenants.some((party) => party.id === links[0].localId)
      )
        throw Error("FIRST_SOURCE_PARTY_IMPORT_REQUIRED");
      const target = state.external_links.find(
        (link) =>
          link.sourceId === source2.sourceId &&
          link.entityType === "tenants" &&
          link.externalId.toLowerCase() === item.nativeId,
      );
      if (target && target.localId !== links[0].localId)
        throw Error("SHARED_NATIVE_PARTY_SPLIT");
      return target
        ? []
        : [
            {
              sourceId: source2.sourceId,
              entityType: "tenants",
              externalId: item.nativeId,
              localId: links[0].localId,
              version: 0,
              syncMode: "reference",
            },
          ];
    });
}

/** Additional resources are accepted only after every real utility row passed. */
export function withUtilityIdentities(index, plan, checkpoint, parentPlan) {
  if (
    plan.namespace !== index.namespace ||
    checkpoint.namespace !== index.namespace ||
    plan.baseIdentityHash !== index.baseIdentityHash ||
    checkpoint.baseIdentityHash !== index.baseIdentityHash ||
    plan.parentPlanHash !== contentHash(parentPlan)
  )
    throw Error("UTILITY_IDENTITY_SCOPE_MISMATCH");
  const aliases = { ...plan.parentAliases };
  for (const row of plan.rows) {
    const receipt = checkpoint.entries[row.key];
    if (
      !receipt ||
      !["created", "preserved"].includes(receipt.status) ||
      receipt.definitionHash !== contentHash(row) ||
      !uuid.test(receipt.nativeId)
    )
      throw Error("VERIFIED_COMPLETE_UTILITY_RECEIPT_REQUIRED");
    aliases[row.logicalId] = receipt.nativeId.toLowerCase();
  }
  const extended = structuredClone(index);
  for (const item of plan.meterMappings) {
    if (
      !extended.sources.some(
        (source) => source.logicalId === item.sourceLogicalId,
      ) ||
      item.meter.scope !== "individual" ||
      !aliases[item.nativeReference.logicalId]
    )
      throw Error("UTILITY_METER_SOURCE_MISMATCH");
    const nativeId = aliases[item.nativeReference.logicalId];
    const old = extended.entities.find(
      (entity) =>
        entity.collection === "meters" && entity.logicalId === item.meter.id,
    );
    if (
      old &&
      (old.nativeId !== nativeId ||
        old.sourceLogicalId !== item.sourceLogicalId)
    )
      throw Error("UTILITY_METER_IDENTITY_CONFLICT");
    if (!old)
      extended.entities.push({
        collection: "meters",
        logicalId: item.meter.id,
        key: item.meter.key,
        nativeId,
        sourceLogicalId: item.sourceLogicalId,
      });
    extended.unconnectedMeters = extended.unconnectedMeters.filter(
      (id) => id !== item.meter.id,
    );
  }
  extended.additionalFictionalMeters = plan.additionalFictionalMeters ?? [];
  extended.utilityReceiptVerified = true;
  return extended;
}

/** Pure merge for configure_rental: it never invokes 1C or sends a message. */
export function mergeUtilityProfiles(core, additions) {
  if (
    core.configured ||
    core.queueStarted ||
    additions.configured ||
    additions.queueStarted
  )
    throw Error("UNSUBMITTED_PROFILE_INPUTS_REQUIRED");
  const merged = structuredClone(core);
  for (const meter of additions.meters) {
    const source = merged.profiles.find(
      (source) => source.sourceLogicalId === meter.sourceLogicalId,
    );
    if (!source) throw Error("UTILITY_PROFILE_SOURCE_NOT_FOUND");
    const { profile, accounts, meters } = source.mapping;
    const unit = profile.units.find(
      (unit) => unit.externalId === meter.unitExternalId,
    );
    const account = accounts.find(
      (account) => account.externalId === meter.accountExternalId,
    );
    const lease =
      account &&
      profile.leases.find(
        (lease) => lease.externalId === account.leaseExternalId,
      );
    if (
      !profile.properties.some(
        (property) => property.externalId === meter.propertyExternalId,
      ) ||
      !unit ||
      unit.propertyExternalId !== meter.propertyExternalId ||
      !lease ||
      lease.unitExternalId !== unit.externalId ||
      !uuid.test(meter.serviceId) ||
      !uuid.test(meter.externalId) ||
      meter.scope !== "individual" ||
      !["electricity", "heating"].includes(meter.resource)
    )
      throw Error("UTILITY_PROFILE_CONTEXT_MISMATCH");
    const { sourceLogicalId, logicalId, ...input } = meter;
    const old = profile.meters.find(
      (old) => old.externalId === meter.externalId,
    );
    if (old && contentHash(old) !== contentHash(input))
      throw Error("UTILITY_PROFILE_ALREADY_HAS_DIFFERENT_BINDING");
    if (!old) {
      profile.meters.push(input);
      meters.push({
        externalId: input.externalId,
        accountExternalId: input.accountExternalId,
        initialValue: input.initialValue,
        active: input.active,
      });
    }
  }
  merged.additionalFictionalMeters = additions.additionalFictionalMeters ?? [];
  merged.sharedAllocationProven = false;
  return merged;
}
