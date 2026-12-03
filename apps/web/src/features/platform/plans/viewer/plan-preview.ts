import type { FloorplanPreview } from "../../../../../../../packages/contracts/src/read-models";

export type PlanPreview = FloorplanPreview;
export type PlanChoice = Pick<
  PlanPreview,
  | "id"
  | "name"
  | "propertyId"
  | "version"
  | "updatedAt"
  | "kind"
  | "buildingId"
  | "floorId"
  | "isDefault"
>;
