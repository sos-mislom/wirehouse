import type { CSSProperties } from "react";
import adminNeutral from "../assets/avatars/admin-neutral.svg";
import adminFemale from "../assets/avatars/admin-female.svg";
import adminMale from "../assets/avatars/admin-male.svg";
import managerNeutral from "../assets/avatars/manager-neutral.svg";
import managerFemale from "../assets/avatars/manager-female.svg";
import managerMale from "../assets/avatars/manager-male.svg";
import workerNeutral from "../assets/avatars/worker-neutral.svg";
import workerFemale from "../assets/avatars/worker-female.svg";
import workerMale from "../assets/avatars/worker-male.svg";
import tenantNeutral from "../assets/avatars/tenant-neutral.svg";
import tenantFemale from "../assets/avatars/tenant-female.svg";
import tenantMale from "../assets/avatars/tenant-male.svg";
import "./role-avatar.css";

const sources = {
  admin: { neutral: adminNeutral, female: adminFemale, male: adminMale },
  manager: {
    neutral: managerNeutral,
    female: managerFemale,
    male: managerMale,
  },
  worker: { neutral: workerNeutral, female: workerFemale, male: workerMale },
  tenant: { neutral: tenantNeutral, female: tenantFemale, male: tenantMale },
};

/** Gender is used only when explicitly supplied; names never select it. */
export function RoleAvatar({
  role,
  size = 32,
  gender = "neutral",
  label,
  className = "",
}: {
  role?: string;
  size?: 24 | 32 | 48;
  gender?: "neutral" | "female" | "male";
  label?: string;
  className?: string;
}) {
  const palette =
    role && Object.hasOwn(sources, role)
      ? sources[role as keyof typeof sources]
      : sources.worker;
  return (
    <img
      className={`role-avatar ${className}`}
      src={palette[gender] ?? palette.neutral}
      alt={label ?? ""}
      aria-hidden={label ? undefined : true}
      width={size}
      height={size}
      style={{ "--avatar-size": `${size}px` } as CSSProperties}
      decoding="async"
    />
  );
}
