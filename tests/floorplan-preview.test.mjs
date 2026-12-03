import test from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./fixtures.mjs";
import { floorplanPreview, listFloorplans, fullFloorplan } from "../apps/api/src/domain/floorplan-preview.js";
import { getOperations } from "../apps/api/src/operations.js";
import { createFloorplanPreviewRoutes } from "../apps/api/src/routes/floorplan-preview.js";
import { readCollectionsFor } from "../apps/api/src/persistence/read-profiles.js";

const square = extra => ({ id: "private-shape-id", type: "polygon", layer: "internal", points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }], ...extra });
const ownPlan = f => f.db.data.floor_plans.find(row => row.propertyId === f.property.id);
function response() {
  return { headers: {}, status: null, body: null, setHeader(name, value) { this.headers[name] = value; }, writeHead(status) { this.status = status; }, end(body) { this.body = body; } };
}
const ok = (out, body) => { out.status = 200; out.body = body; };
const json = (out, status, body) => { out.status = status; out.body = body; };

test("Floorplan metadata omits editor payloads and numeric SVG never embeds user labels, identities or image URLs", t => {
  const f = fixture(); t.after(f.cleanup);
  const plan = ownPlan(f);
  plan.geometry = [square({ label: '<script>alert(1)</script><image href="https://private.invalid"/>' })];
  plan.image = "data:image/png;base64,PRIVATE";
  const before = structuredClone(f.db.data), preview = floorplanPreview(f.db, f.manager, plan.id);
  assert.equal(preview.metadata.id, plan.id); assert.equal(preview.metadata.hasImage, true);
  assert.deepEqual(preview.metadata.geometryCounts, { shapes: 1, points: 4 });
  assert.equal(preview.metadata.thumbnailAvailable, true); assert.equal(preview.metadata.truncated, false);
  assert.equal("image" in preview.metadata, false); assert.equal("geometry" in preview.metadata, false);
  assert.match(preview.svg, /^<svg /); assert.match(preview.svg, /width="320" height="240"/);
  assert.match(preview.svg, /<polygon points="/);
  assert.doesNotMatch(preview.svg, /script|href|image|foreignObject|private-shape|internal|PRIVATE|private\.invalid/i);
  assert.deepEqual(f.db.data, before);
  for (const endpoint of [`/api/floorplans/${plan.id}`, `/api/floorplans/${plan.id}/thumbnail.svg`]) {
    const profile = readCollectionsFor(endpoint);
    for (const collection of ['floor_plans','users','user_assignments','units','leases','equipment']) assert.ok(profile.includes(collection));
    for (const collection of ['exchange_outbox','exchange_inbox','handover_inspections','entity_documents','tickets']) assert.equal(profile.includes(collection),false);
  }
});

test("Floorplan preview preserves staff/property access and filters current unit/equipment scope", t => {
  const f = fixture(); t.after(f.cleanup);
  const plan = ownPlan(f), tenant = f.db.getTenantPortalUser(f.tenant.id);
  const second = f.db.createUnit({ propertyId: f.property.id, number: "102", floor: 1, area: 50, type: "office", status: "vacant" });
  for (const assignment of f.db.data.user_assignments.filter(row => row.userId === f.worker.id)) {
    assignment.scopeType = "unit"; assignment.scopeId = f.unit.id;
  }
  plan.geometry = [square({ unitId: f.unit.id }), square({ unitId: second.id, layer: "restricted" }), square({ unitId: f.otherUnit.id }), square({ equipmentId: "missing-equipment" })];
  assert.deepEqual(floorplanPreview(f.db, f.worker, plan.id).metadata.geometryCounts, { shapes: 1, points: 4 });
  plan.markers = [{ unitId: second.id, x: 10, y: 10 }, { unitId: f.unit.id, x: 20, y: 20 }];
  const full = fullFloorplan(f.db, f.worker, plan.id);
  assert.deepEqual(full.geometry.map(shape => shape.unitId), [f.unit.id]);
  assert.deepEqual(full.layers, ["internal"]);
  assert.deepEqual(full.markers.map(marker => marker.unitId), [f.unit.id]);
  assert.equal(listFloorplans(f.db, f.worker, f.property.id, null, f.unit.id)[0].id, plan.id);
  assert.throws(() => listFloorplans(f.db, f.worker, f.property.id, null, second.id), error => error.status === 403);
  assert.deepEqual(getOperations(f.db, f.worker, { includeFloorplans: false }).floorplans, []);
  assert.equal(readCollectionsFor("/api/operations", new URLSearchParams("floorplans=omit")).includes("floor_plans"), false);
  for (const actor of [tenant, { ...f.manager, is_active: 0 }])
    assert.throws(() => floorplanPreview(f.db, actor, plan.id), error => error.status === 403);
  const foreign = f.db.data.floor_plans.find(row => row.propertyId === f.other.id);
  assert.throws(() => floorplanPreview(f.db, f.manager, foreign.id), error => error.status === 403);
  plan.unitId = second.id;
  assert.throws(() => floorplanPreview(f.db, f.worker, plan.id), error => error.status === 403);
});

test("Dense geometry and invalid coordinates stay bounded and expose truncation; image-only plans have no invented thumbnail", t => {
  const f = fixture(); t.after(f.cleanup); const plan = ownPlan(f);
  plan.geometry = [square({ points: Array.from({ length: 2001 }, (_, index) => ({ x: Math.cos(index) * 1e9, y: Math.sin(index) * 1e9 })) }), square({ points: [{ x: Infinity, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }] })];
  const dense = floorplanPreview(f.db, f.manager, plan.id);
  assert.equal(dense.metadata.truncated, true); assert.equal(dense.metadata.geometryCounts.points, 2001);
  assert.ok(Buffer.byteLength(dense.svg) <= 64 * 1024);
  const points = [...dense.svg.matchAll(/ points="([^"]*)"/g)].flatMap(match => match[1].split(" "));
  assert.equal(points.length, 2000); assert.doesNotMatch(dense.svg, /Infinity|NaN/);
  plan.geometry = []; plan.image = "https://private.invalid/plan.png";
  const image = floorplanPreview(f.db, f.manager, plan.id);
  assert.equal(image.metadata.hasImage, true); assert.equal(image.metadata.thumbnailAvailable, false); assert.equal(image.svg, null);
});

test("Preview routes authenticate before output and send private SVG with strict content policy and typed unavailability", async t => {
  const f = fixture(); t.after(f.cleanup); const plan = ownPlan(f); plan.geometry = [square()];
  const url = new URL(`/api/floorplans/${plan.id}/thumbnail.svg`, "https://example.invalid");
  let allowed = false, checks = 0;
  const handler = createFloorplanPreviewRoutes({ db: f.db, ok, json, requireAuth(request, out) { checks++; if (!allowed) { json(out, 401, { code: "AUTH_REQUIRED" }); return null; } return f.manager; } });
  let out = response(); assert.equal(await handler({ method: "GET" }, out, url), true);
  assert.equal(out.status, 401); assert.equal(checks, 1);
  allowed = true; out = response(); await handler({ method: "GET" }, out, url);
  assert.equal(out.status, 200); assert.equal(out.headers["Cache-Control"], "private, no-store");
  assert.equal(out.headers["X-Content-Type-Options"], "nosniff");
  assert.match(out.headers["Content-Security-Policy"], /default-src 'none'.*sandbox/);
  assert.match(out.headers["Content-Type"], /^image\/svg\+xml/);
  assert.equal(out.headers["Content-Length"], Buffer.byteLength(out.body));
  plan.geometry = []; out = response(); await handler({ method: "GET" }, out, url);
  assert.equal(out.status, 404); assert.equal(out.body.code, "THUMBNAIL_UNAVAILABLE");
  out = response(); await handler({ method: "POST" }, out, url); assert.equal(out.status, 405);
});
