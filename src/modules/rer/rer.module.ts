import { Module } from "@nestjs/common";
import { RerAdminController, RerMarketController } from "./rer.controller";
import { RerClientService } from "./rer.client.service";
import { RerSyncService } from "./rer.sync.service";

/**
 * RER (السجل العقاري) — ownership-transfer market data for the map.
 * Env vars: see rer.config.ts. Schema: db/drizzle/0106_rer_transactions.sql.
 */
@Module({
  controllers: [RerMarketController, RerAdminController],
  providers: [RerClientService, RerSyncService],
})
export class RerModule {}
