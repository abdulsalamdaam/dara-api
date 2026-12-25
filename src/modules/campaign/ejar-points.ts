import { Inject, Injectable } from "@nestjs/common";
import { DRIZZLE, type Drizzle } from "../../database/database.module";
import type { EjarPointsPort } from "../ejar/ejar.lookup.service";
import { holdPoints, pointsBalance, pointsService, releasePoints, settlePoints, type PointsHold } from "./points";

export const EJAR_SERVICE_KEY = "ejar_lookup";

/** Pays an Ejar lookup past the plan's allowance from the account's points. */
@Injectable()
export class EjarPoints implements EjarPointsPort {
  constructor(@Inject(DRIZZLE) private readonly db: Drizzle) {}
  async offer(accountId: number) {
    const s = await pointsService(this.db, EJAR_SERVICE_KEY);
    return s ? { cost: s.cost, balance: await pointsBalance(this.db, accountId) } : null;
  }
  hold(accountId: number, userId: number, contractNumber: string) {
    return holdPoints(this.db, { userId: accountId, actorId: userId, serviceKey: EJAR_SERVICE_KEY, ref: contractNumber });
  }
  settle(h: PointsHold) { return settlePoints(this.db, h); }
  release(h: PointsHold) { return releasePoints(this.db, h); }
}
