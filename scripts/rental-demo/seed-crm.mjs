import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { contentHash } from "./identity.mjs";
import {
  nativeIdentityIndex,
  secondSourcePartyBindings,
  withUtilityIdentities,
} from "./crm-identity.mjs";

export function verifyQaDatabase(context) {
  const url = new URL(context.databaseUrl);
  const name = decodeURIComponent(url.pathname.slice(1));
  if (
    !/^wirehouse_rental_20261129_[a-z0-9]+$/.test(name) ||
    name !== context.expectedDatabaseName ||
    !["localhost", "127.0.0.1"].includes(url.hostname) ||
    url.port !== "5598"
  )
    throw Error("EXPLICIT_NEW_RENTAL_QA_DATABASE_REQUIRED");
  return name;
}

async function atomicJson(filename, value) {
  await fs.mkdir(path.dirname(filename), { recursive: true });
  const pending = filename + ".pending";
  const file = await fs.open(pending, "w", 0o600);
  try {
    await file.writeFile(JSON.stringify(value, null, 2) + "\n", "utf8");
    await file.sync();
  } finally {
    await file.close();
  }
  await fs.rename(pending, filename);
}
async function readOptional(filename) {
  try {
    return JSON.parse(await fs.readFile(filename, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}
const sha = (text) => crypto.createHash("sha256").update(text).digest("hex");

/** Ordinary domain initialization, run only inside the caller's SQL write scope. */
export async function bootstrapCrm(db, dataset, index, intent, persistIntent) {
  const { saveSource, rotateSourceToken } =
    await import("../../apps/api/src/domain/accounting.js");
  const definitionHash = contentHash({
    namespace: index.namespace,
    baseIdentityHash: index.baseIdentityHash,
    sources: index.sources,
  });
  let receipts;
  if (typeof db.auditPage === "function")
    receipts = (
      await db.auditPage({
        entityId: dataset.namespace,
        query: "rental_seed_bootstrap",
        limit: 100,
        offset: 0,
      }, { fixtureReceipts: true })
    ).items;
  else receipts = db.data.audit_log;
  const previous = receipts.find(
    (item) =>
      item.action === "rental_seed_bootstrap" &&
      item.entityId === dataset.namespace,
  );
  if (previous) {
    if (
      previous.changes.definitionHash !== definitionHash ||
      !intent?.admin?.id ||
      intent.definitionHash !== definitionHash
    )
      throw Error("BOOTSTRAP_RECEIPT_CONFLICT");
    const admin = db.getById("users", intent.admin.id);
    if (!admin || admin.role !== "admin" || admin.email !== intent.admin.email)
      throw Error("BOOTSTRAP_ADMIN_MISSING");
    for (const source of intent.sources) {
      const row = db.getById("accounting_sources", source.sourceId);
      if (
        !row ||
        row.environment !== "test" ||
        row.tokenHash !== sha(source.token)
      )
        throw Error("BOOTSTRAP_SOURCE_TOKEN_CONFLICT");
    }
    return { ...intent, preserved: true };
  }
  if (
    db.data.users.length ||
    db.data.accounting_sources.length ||
    db.data.external_links.length
  )
    throw Error("BOOTSTRAP_REQUIRES_EMPTY_NEW_DATABASE");
  const persona = dataset.records.people.find(
    (person) => person.role === "admin",
  );
  const password =
    intent?.admin?.password ?? crypto.randomBytes(24).toString("base64url");
  const admin = db.createUser({
    fullName: persona.fullName,
    email: persona.email,
    phone: persona.phone,
    password,
    role: "admin",
    propertyId: null,
  });
  const sources = index.sources.map((expected) => {
    const source = saveSource(db, admin, null, {
      name: expected.name,
      environment: "test",
      active: true,
    });
    const rotated = rotateSourceToken(db, source.id);
    return {
      sourceLogicalId: expected.logicalId,
      sourceId: source.id,
      token: rotated.token,
      organizationNativeId: expected.organizationNativeId,
      baseIdentityHash: index.baseIdentityHash,
    };
  });
  const result = {
    schemaVersion: 1,
    namespace: dataset.namespace,
    definitionHash,
    baseIdentityHash: index.baseIdentityHash,
    admin: {
      id: admin.id,
      logicalId: persona.id,
      email: persona.email,
      password,
    },
    sources,
    externalDelivery: false,
    productionWrites: false,
    preserved: false,
  };
  // If the process stops after SQL commit, this intent retains the exact raw
  // credentials whose hashes were committed; a retry validates, never rotates.
  await persistIntent(result);
  db.audit(
    admin,
    "rental_seed_bootstrap",
    "rental_dataset",
    dataset.namespace,
    {
      definitionHash,
      adminId: admin.id,
      sourceIds: sources.map((source) => source.sourceId),
      externalDelivery: false,
    },
  );
  return result;
}

export async function runCrmSeed(options) {
  const dataset = JSON.parse(
    await fs.readFile(path.join(options.package, "dataset.json"), "utf8"),
  );
  const manifest = JSON.parse(
    await fs.readFile(path.join(options.package, "manifest.json"), "utf8"),
  );
  if (contentHash(dataset) !== manifest.datasetSha256)
    throw Error("DATASET_HASH_MISMATCH");
  const plan = JSON.parse(await fs.readFile(options.nativePlan, "utf8"));
  const checkpoint = JSON.parse(
    await fs.readFile(options.nativeCheckpoint, "utf8"),
  );
  let index = nativeIdentityIndex(dataset, plan, checkpoint);
  if (Boolean(options.utilityPlan) !== Boolean(options.utilityCheckpoint))
    throw Error("UTILITY_PLAN_AND_CHECKPOINT_REQUIRED_TOGETHER");
  if (options.utilityPlan)
    index = withUtilityIdentities(
      index,
      JSON.parse(await fs.readFile(options.utilityPlan, "utf8")),
      JSON.parse(await fs.readFile(options.utilityCheckpoint, "utf8")),
      plan,
    );
  if (!options.apply) {
    await atomicJson(
      path.join(options.output, "crm-native-identity-plan.json"),
      index,
    );
    return {
      status: "dry_run",
      phase: options.phase,
      sources: index.sources.length,
      nativeIdentities: index.entities.length,
      databaseCalls: 0,
      productionWrites: false,
    };
  }
  const context = JSON.parse(await fs.readFile(options.context, "utf8"));
  verifyQaDatabase(context);
  const { openDatabase } =
    await import("../../apps/api/src/persistence/database.js");
  const db = await openDatabase({ databaseUrl: context.databaseUrl });
  const intentPath = path.join(options.output, "bootstrap.intent.private.json");
  try {
    if (options.phase === "bootstrap") {
      const intent =
        (await readOptional(
          path.join(options.output, "bootstrap.private.json"),
        )) ?? (await readOptional(intentPath));
      const result = await db.requestScope(
        { source: "rental-fixture-bootstrap" },
        () =>
          bootstrapCrm(db, dataset, index, intent, async (value) =>
            atomicJson(intentPath, value),
          ),
      );
      await atomicJson(
        path.join(options.output, "bootstrap.private.json"),
        result,
      );
      return {
        status: "applied",
        phase: options.phase,
        sources: result.sources.length,
        preserved: result.preserved,
        productionWrites: false,
        externalDelivery: false,
      };
    }
    const bootstrap =
      (await readOptional(
        path.join(options.output, "bootstrap.private.json"),
      )) ?? (await readOptional(intentPath));
    if (
      !bootstrap ||
      bootstrap.namespace !== dataset.namespace ||
      bootstrap.baseIdentityHash !== index.baseIdentityHash
    )
      throw Error("VERIFIED_BOOTSTRAP_REQUIRED");
    if (options.phase === "hydrate") {
      const { hydrateCrm, createPrivatePersonInputs } =
        await import("./hydrate-crm.mjs");
      const inputsPath = path.join(
        options.output,
        "people-inputs.private.json",
      );
      const inputs =
        (await readOptional(inputsPath)) ?? createPrivatePersonInputs(dataset);
      if (inputs.namespace !== dataset.namespace)
        throw Error("PEOPLE_INPUT_SCOPE_MISMATCH");
      await atomicJson(inputsPath, inputs);
      const result = await db.requestScope(
        { source: "rental-fixture-hydrate" },
        async () => {
          const value = await hydrateCrm(db, dataset, index, bootstrap, inputs);
          await atomicJson(
            path.join(options.output, "hydration.intent.private.json"),
            value,
          );
          return value;
        },
      );
      await atomicJson(
        path.join(options.output, "hydration.private.json"),
        result,
      );
      return {
        status: "applied",
        phase: options.phase,
        created: result.created,
        preserved: result.preserved,
        roles: result.credentials.length,
        externalDelivery: false,
        productionWrites: false,
        wholeRequirementsPassed: false,
      };
    }
    if (options.phase === "documents") {
      const { attachCrmDocuments } = await import("./attach-crm-documents.mjs");
      const hydration = await readOptional(
        path.join(options.output, "hydration.private.json"),
      );
      if (!hydration || !context.documentStoragePath)
        throw Error("HYDRATION_AND_EXPLICIT_QA_DOCUMENT_STORAGE_REQUIRED");
      const result = await db.requestScope(
        { source: "rental-fixture-blank-documents" },
        () =>
          attachCrmDocuments(
            db,
            dataset,
            hydration,
            bootstrap,
            context.documentStoragePath,
          ),
      );
      await atomicJson(
        path.join(options.output, "documents.private.json"),
        result,
      );
      return {
        status: "applied",
        phase: options.phase,
        created: result.created,
        preserved: result.preserved,
        pending: result.pending.length,
        blankTemplatesOnly: true,
        productionWrites: false,
      };
    }
    if (options.phase === "initial-workflow") {
      const { initializeTicketConditions } =
        await import("./initial-workflow.mjs");
      const hydration = await readOptional(
        path.join(options.output, "hydration.private.json"),
      );
      if (!hydration) throw Error("VERIFIED_HYDRATION_REQUIRED");
      const result = await db.requestScope(
        { source: "rental-fixture-conditions" },
        () => initializeTicketConditions(db, dataset, hydration, bootstrap),
      );
      await atomicJson(
        path.join(options.output, "initial-workflow.private.json"),
        result,
      );
      return {
        status: "applied",
        phase: options.phase,
        applied: result.applied,
        preserved: result.preserved,
        performedWorkClaimed: false,
        wholeRequirementsPassed: false,
        productionWrites: false,
      };
    }
    if (options.phase === "prebind-source2") {
      const { saveExternalLink } =
        await import("../../apps/api/src/domain/accounting.js");
      const bindings = await db.requestScope(
        { source: "rental-fixture-source2-reference" },
        () => {
          const values = secondSourcePartyBindings(
            index,
            db.data,
            bootstrap.sources,
          );
          for (const value of values) saveExternalLink(db, value);
          const actor = db.getById("users", bootstrap.admin.id);
          if (values.length)
            db.audit(
              actor,
              "rental_source2_party_references",
              "rental_dataset",
              dataset.namespace,
              { baseIdentityHash: index.baseIdentityHash, bindings: values },
            );
          return values;
        },
      );
      await atomicJson(
        path.join(options.output, "source2-party-references.private.json"),
        {
          bindings,
          namespace: dataset.namespace,
          baseIdentityHash: index.baseIdentityHash,
        },
      );
      return {
        status: "applied",
        phase: options.phase,
        explicitBindings: bindings.length,
        productionWrites: false,
      };
    }
    throw Error("UNKNOWN_CRM_SEED_PHASE");
  } finally {
    await db.close();
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const options = { phase: "bootstrap", apply: false };
  for (let i = 2; i < process.argv.length; i++) {
    const key = process.argv[i];
    if (key === "--apply") {
      options.apply = true;
      continue;
    }
    const fields = {
      "--package": "package",
      "--native-plan": "nativePlan",
      "--native-checkpoint": "nativeCheckpoint",
      "--context": "context",
      "--output": "output",
      "--phase": "phase",
      "--utility-plan": "utilityPlan",
      "--utility-checkpoint": "utilityCheckpoint",
    };
    if (!fields[key] || !process.argv[i + 1])
      throw Error("UNKNOWN_OR_MISSING_CRM_SEED_ARGUMENT");
    options[fields[key]] = process.argv[++i];
  }
  if (
    !["package", "nativePlan", "nativeCheckpoint", "output"].every(
      (key) => options[key],
    ) ||
    (options.apply && !options.context)
  )
    throw Error("EXPLICIT_CRM_SEED_INPUTS_REQUIRED");
  console.log(JSON.stringify(await runCrmSeed(options)));
}
