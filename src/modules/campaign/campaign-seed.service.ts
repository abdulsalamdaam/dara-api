import { Inject, Injectable, Logger, type OnApplicationBootstrap } from "@nestjs/common";
import { sql } from "drizzle-orm";
import { legalDocumentsTable, legalVersionsTable, pointPacksTable, pointServicesTable, promotionsTable } from "@dara/database";
import { DRIZZLE, type Drizzle } from "../../database/database.module";
import { LEGAL_V1 } from "./legal-texts";

/**
 * First contents of the campaign tables, each inserted only while its table is
 * empty. The legal texts start published (sign-up needs them); everything that
 * gives something away or charges for something — the promotion, the point
 * services and packs — starts switched OFF, with starting figures an admin
 * must review before turning it on.
 */
@Injectable()
export class CampaignSeedService implements OnApplicationBootstrap {
  private readonly log = new Logger("CampaignSeed");
  constructor(@Inject(DRIZZLE) private readonly db: Drizzle) {}

  async onApplicationBootstrap(): Promise<void> {
    try { await this.seed(); } catch (err: any) { this.log.error(`seeding failed: ${err?.message ?? err}`); }
  }

  async seed(): Promise<void> {
    await this.db.transaction(async (raw) => {
      const tx = raw as unknown as Drizzle;
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('campaign_seed'))`);
      const empty = async (table: string) => {
        const r: any = await tx.execute(sql.raw(`select 1 from ${table} limit 1`));
        return (r.rows ?? r).length === 0;
      };
      if (await empty("legal_documents")) {
        const now = new Date();
        await tx.insert(legalDocumentsTable).values(LEGAL_V1.map((d, i) => ({ key: d.key, titleAr: d.titleAr, titleEn: d.titleEn, consentAt: d.consentAt, sort: i + 1 })));
        await tx.insert(legalVersionsTable).values(LEGAL_V1.map((d) => ({
          documentKey: d.key, version: 1, status: "published" as const, titleAr: d.titleAr, titleEn: d.titleEn, bodyAr: d.bodyAr, bodyEn: d.bodyEn,
          isMaterial: true, effectiveAt: now, publishedAt: now,
        })));
      }
      if (await empty("promotions")) {
        await tx.insert(promotionsTable).values({
          key: "second-year-free", nameAr: "السنة الثانية مجاناً", nameEn: "Second year free",
          summaryAr: "ادفع اشتراك سنة واحصل على 12 شهراً إضافية مجاناً على نفس الباقة. للعملاء الجدد. وأيضاً ضمان ذهبي لمدة 14 يوماً لاسترداد المبلغ بالكامل.",
          summaryEn: "Pay for one year and get 12 more months free on the same plan. For new customers. Plus a 14-day golden guarantee: a full refund.",
          bonusMonths: 12, cycles: ["yearly"], newCustomersOnly: true, isActive: false,
        });
      }
      if (await empty("point_services")) {
        await tx.insert(pointServicesTable).values([
          { key: "ejar_lookup", nameAr: "استعلام عقد من إيجار", nameEn: "Ejar contract lookup", descriptionAr: "بعد انتهاء استعلامات الباقة", descriptionEn: "Once the plan's own lookups are used", cost: 10, sort: 1 },
          { key: "najiz_inquiry", nameAr: "استعلام ناجز", nameEn: "Najiz inquiry", descriptionAr: "عند توفر الربط", descriptionEn: "When the integration is available", cost: 10, sort: 2 },
          { key: "wathq_inquiry", nameAr: "استعلام واثق", nameEn: "Wathq inquiry", descriptionAr: "عند توفر الربط", descriptionEn: "When the integration is available", cost: 10, sort: 3 },
        ]);
      }
      if (await empty("point_packs")) {
        await tx.insert(pointPacksTable).values([
          { nameAr: "حزمة 100 نقطة", nameEn: "100 points", points: 100, priceSar: "100.00", sort: 1 },
          { nameAr: "حزمة 500 نقطة", nameEn: "500 points", points: 500, priceSar: "450.00", sort: 2 },
          { nameAr: "حزمة 1,000 نقطة", nameEn: "1,000 points", points: 1000, priceSar: "800.00", sort: 3 },
        ]);
      }
    });
  }
}
