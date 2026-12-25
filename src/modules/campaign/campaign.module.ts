import { Module } from "@nestjs/common";
import { LimitsModule } from "../limits/limits.module";
import { AdminCampaignController, MeCampaignController, PublicCampaignController } from "./campaign.controllers";
import { CampaignSeedService } from "./campaign-seed.service";

/**
 * The launch campaign: legal documents with versions and consent, promotions
 * (free months on a paid subscription), the refund guarantee and the points
 * wallet. Rules live in legal.ts / promotions.ts / refunds.ts / points.ts;
 * sign-up, checkout and the Ejar lookup call them directly.
 */
@Module({
  imports: [LimitsModule],
  controllers: [PublicCampaignController, MeCampaignController, AdminCampaignController],
  providers: [CampaignSeedService],
})
export class CampaignModule {}
