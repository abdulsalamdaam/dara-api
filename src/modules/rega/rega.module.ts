import { Module } from "@nestjs/common";
import { RegaAdminController, RegaIndicatorsController } from "./rega.controller";
import { RegaClient } from "./rega.client";
import { RegaSyncService } from "./rega.sync.service";

/**
 * REGA rental indicators («المؤشر التفصيلي», rei.sakani.sa): Ejar lease statistics per
 * city/district/month/unit type, synced monthly into rega_* for the map's rent layer.
 * Env vars: see rega.client.ts. Schema: db/drizzle/0108_rega_indicators.sql.
 */
@Module({
  controllers: [RegaIndicatorsController, RegaAdminController],
  providers: [RegaClient, RegaSyncService],
})
export class RegaModule {}
