import { and, eq, or } from "drizzle-orm";
import { contractsTable } from "@dara/database";

/**
 * The contracts of a tenant: the ones linked to their record (`tenant_id`) or
 * carrying their phone, always inside their own account. Phone alone hid a
 * contract whose copied number was empty or typed differently, while its
 * vouchers (matched by tenant_id) still showed.
 */
export function tenantContractsWhere(t: { id: number; userId: number; phone: string | null }) {
  return and(
    eq(contractsTable.userId, t.userId),
    t.phone ? or(eq(contractsTable.tenantId, t.id), eq(contractsTable.tenantPhone, t.phone)) : eq(contractsTable.tenantId, t.id),
  );
}
