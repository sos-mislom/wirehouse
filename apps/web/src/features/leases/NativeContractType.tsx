import type { LeaseContractType } from "../../../../../packages/contracts/src/lease-contract-type";
import { leaseContractTypeLabel } from "../../../../../packages/contracts/src/lease-contract-type";
import "./native-contract-type.css";

export function NativeContractType({ value }: { value?: LeaseContractType | null }) {
  return <small className="lease-native-type">Вид договора (1С): {leaseContractTypeLabel(value)}</small>;
}
