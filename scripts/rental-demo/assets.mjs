import { readFile } from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

function within(root, relative) {
  const target = path.resolve(root, relative),
    prefix = path.resolve(root) + path.sep;
  assert.ok(target.startsWith(prefix), "Asset escaped its source directory");
  return target;
}
export async function verifyAssets(dataset, repositoryRoot) {
  const assetRoot = path.resolve(
    repositoryRoot,
    "apps/api/assets/document-templates",
  );
  const catalog = JSON.parse(
    await readFile(path.join(assetRoot, "catalog.json"), "utf8"),
  );
  const templates = new Map(
    catalog.items.flatMap((item) =>
      item.files.map((file) => [
        file.asset,
        { ...file, entityTypes: item.entityTypes, formType: item.formType },
      ]),
    ),
  );
  const results = [];
  for (const key of new Set(
    dataset.records.documents.map((x) => x.sourceAssetKey),
  )) {
    const template = templates.get(key);
    assert.ok(template, `Unknown document template ${key}`);
    assert.equal(template.formType, "blank");
    for (const document of dataset.records.documents.filter(
      (x) => x.sourceAssetKey === key,
    ))
      assert.ok(
        template.entityTypes.includes(document.entityType),
        `Template ${key} is unsuitable for ${document.entityType}`,
      );
    const data = await readFile(within(assetRoot, key)),
      sha256 = createHash("sha256").update(data).digest("hex");
    assert.equal(
      data.length,
      template.sizeBytes,
      `Template size changed ${key}`,
    );
    assert.equal(sha256, template.sha256, `Template content changed ${key}`);
    if (key.endsWith(".pdf")) {
      assert.equal(data.subarray(0, 5).toString(), "%PDF-");
      assert.ok(data.subarray(-1024).includes(Buffer.from("%%EOF")));
    } else {
      assert.equal(data.readUInt32LE(0), 0x04034b50);
      assert.ok(data.includes(Buffer.from("[Content_Types].xml")));
      assert.ok(data.includes(Buffer.from("word/document.xml")));
    }
    results.push({
      key,
      kind: "blank_document_template",
      sha256,
      sizeBytes: data.length,
    });
  }
  for (const photo of dataset.photoAssets) {
    const data = await readFile(within(repositoryRoot, photo.relativePath));
    assert.equal(data.readUInt16BE(0), 0xffd8);
    assert.equal(data.readUInt16BE(data.length - 2), 0xffd9);
    results.push({
      key: photo.key,
      kind: "real_reference_photo",
      sha256: createHash("sha256").update(data).digest("hex"),
      sizeBytes: data.length,
      claimedCaptureAtProperty: false,
    });
  }
  return { valid: true, assets: results, actualRuntimeOpenClaimed: false };
}
