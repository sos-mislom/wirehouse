import { contentHash } from "./identity.mjs";
import { validateRentalDataset } from "./validate.mjs";

export function createDatasetManifest(dataset) {
  const validation = validateRentalDataset(dataset);
  return {
    schemaVersion: 1,
    kind: "rental_dataset_blueprint",
    datasetVersion: dataset.datasetVersion,
    namespace: dataset.namespace,
    asOf: dataset.asOf,
    datasetSha256: contentHash(dataset),
    executionPolicy: dataset.executionPolicy,
    counts: validation.counts,
    entries: Object.entries(dataset.records)
      .flatMap(([kind, rows]) =>
        rows.map((row) => ({
          kind,
          key: row.key,
          logicalId: row.id,
          sha256: contentHash(row),
        })),
      )
      .sort((a, b) =>
        `${a.kind}/${a.key}`.localeCompare(`${b.kind}/${b.key}`, "en"),
      ),
  };
}

/** Create-only reconciliation never resets records changed during a presentation. */
export function planReconciliation(
  manifest,
  checkpoint = { namespace: manifest.namespace, entries: [] },
) {
  if (checkpoint.namespace !== manifest.namespace)
    throw Error("DATASET_NAMESPACE_MISMATCH");
  const previous = new Map();
  for (const entry of checkpoint.entries) {
    const key = `${entry.kind}/${entry.key}`;
    if (previous.has(key)) throw Error("DUPLICATE_CREATION_RECEIPT");
    previous.set(key, entry);
  }
  const plan = {
    create: [],
    preserve: [],
    conflicts: [],
    executionAllowed: false,
    nativeMetadataRequired: true,
  };
  for (const entry of manifest.entries) {
    const old = previous.get(`${entry.kind}/${entry.key}`);
    if (!old) plan.create.push(entry);
    else if (old.logicalId === entry.logicalId && old.sha256 === entry.sha256)
      plan.preserve.push({
        kind: entry.kind,
        key: entry.key,
        logicalId: entry.logicalId,
        localId: old.localId ?? null,
        policy: "preserve_existing_progress",
      });
    else
      plan.conflicts.push({
        kind: entry.kind,
        key: entry.key,
        code: "CREATION_RECEIPT_CONTENT_CONFLICT",
      });
  }
  for (const old of previous.values())
    if (!manifest.entries.some((e) => e.kind === old.kind && e.key === old.key))
      plan.conflicts.push({
        kind: old.kind,
        key: old.key,
        code: "UNEXPECTED_CREATION_RECEIPT",
      });
  return plan;
}
