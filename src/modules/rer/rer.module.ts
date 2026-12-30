import { Module } from "@nestjs/common";
import { RerAdminController, RerMarketController } from "./rer.controller";
import { RerClientService } from "./rer.client.service";
import { RerInquiriesController } from "./rer.inquiries.controller";
import { RerInquiriesService } from "./rer.inquiries.service";
import { RerSyncService } from "./rer.sync.service";

/**
 * RER (السجل العقاري) — ownership-transfer market data for the map,
 * and deed inquiries on its Verification service.
 * Env vars: see rer.config.ts. Schema: db/drizzle/0106_rer_transactions.sql, 0113_rer_inquiries.sql.
 */
@Module({
  controllers: [RerMarketController, RerInquiriesController, RerAdminController],
  providers: [RerClientService, RerInquiriesService, RerSyncService],
})
export class RerModule {}
