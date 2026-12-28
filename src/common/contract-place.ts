import { asc, eq, inArray, sql } from "drizzle-orm";
import { contractUnitsTable, propertiesTable, unitsTable } from "@dara/database";
import type { Drizzle } from "../database/database.module";

/** Where a contract is: its property (or properties) and unit numbers, ready to print. */
export type ContractPlace = { propertyName: string | null; unitNumbers: string[] };

type PlaceRow = { contractId: number; propertyName: string | null; unitNumber: string | null };

/** Groups (contract, property, unit) rows; a contract over two buildings names both once each. */
export function groupPlaces(rows: PlaceRow[]): Map<number, ContractPlace> {
  const names = new Map<number, string[]>();
  const units = new Map<number, string[]>();
  const add = (m: Map<number, string[]>, id: number, v: string | null) => {
    const list = m.get(id) ?? [];
    const s = v?.trim();
    if (s && !list.includes(s)) list.push(s);
    m.set(id, list);
  };
  for (const r of rows) {
    add(names, r.contractId, r.propertyName);
    add(units, r.contractId, r.unitNumber);
  }
  return new Map([...names].map(([id, n]) => [id, { propertyName: n.join("، ") || null, unitNumbers: units.get(id) ?? [] }]));
}

/**
 * The place of each contract. Ending a contract deletes its contract_units, so
 * an ended one is read from the snapshot taken just before that
 * (finance_contract_dims); one ended before snapshots existed has no entry.
 *
 * Callers pass ids already limited to what the login may see.
 */
export async function contractPlaces(db: Drizzle, contractIds: (number | null | undefined)[]): Promise<Map<number, ContractPlace>> {
  const ids = [...new Set(contractIds.filter((x): x is number => x != null))];
  if (!ids.length) return new Map();
  const live = await db
    .select({ contractId: contractUnitsTable.contractId, propertyName: propertiesTable.name, unitNumber: unitsTable.unitNumber })
    .from(contractUnitsTable)
    .innerJoin(unitsTable, eq(unitsTable.id, contractUnitsTable.unitId))
    .leftJoin(propertiesTable, eq(propertiesTable.id, unitsTable.propertyId))
    .where(inArray(contractUnitsTable.contractId, ids))
    .orderBy(asc(contractUnitsTable.id));
  const places = groupPlaces(live);

  const ended = ids.filter((id) => !places.has(id));
  if (!ended.length) return places;
  // Raw SQL: the finance tables are not part of the @dara/database schema export.
  type Dim = { contractId: number; unitIds: number[] | null; propertyName: string | null };
  const res: any = await db.execute(sql`
    select d.contract_id as "contractId", d.unit_ids as "unitIds", p.name as "propertyName"
      from finance_contract_dims d left join properties p on p.id = d.property_id
     where d.contract_id in (${sql.join(ended.map((id) => sql`${id}`), sql`, `)})`).catch(() => null); // absent on a database without accounting
  const dims: Dim[] = res?.rows ?? res ?? [];
  const unitIds = [...new Set(dims.flatMap((d) => d.unitIds ?? []))];
  const numberOf = new Map(unitIds.length
    ? (await db.select({ id: unitsTable.id, n: unitsTable.unitNumber }).from(unitsTable).where(inArray(unitsTable.id, unitIds))).map((u) => [u.id, u.n] as const)
    : []);
  const past = groupPlaces(dims.flatMap((d): PlaceRow[] => d.unitIds?.length
    ? d.unitIds.map((u) => ({ contractId: d.contractId, propertyName: d.propertyName, unitNumber: numberOf.get(u) ?? null }))
    : [{ contractId: d.contractId, propertyName: d.propertyName, unitNumber: null }]));
  for (const [id, p] of past) places.set(id, p);
  return places;
}
