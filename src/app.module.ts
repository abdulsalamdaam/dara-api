import { MiddlewareConsumer, Module, NestModule } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { APP_FILTER, APP_GUARD } from "@nestjs/core";
import { ThrottlerModule } from "@nestjs/throttler";
import { OtpThrottlerGuard } from "./common/throttler";
import { LoggingModule } from "./common/logging/app-log.service";
import { AllExceptionsFilter } from "./common/logging/all-exceptions.filter";
import { RequestLogMiddleware } from "./common/logging/request-log.middleware";

import { DatabaseModule } from "./database/database.module";
import { TwilioModule } from "./modules/twilio/twilio.module";
import { SmsModule } from "./modules/sms/sms.module";
import { EmailModule } from "./modules/email/email.module";
import { UploadsModule } from "./modules/uploads/uploads.module";
import { HealthModule } from "./modules/health/health.module";
import { AuthModule } from "./modules/auth/auth.module";
import { StatsModule } from "./modules/stats/stats.module";
import { DashboardModule } from "./modules/dashboard/dashboard.module";
import { MobileLandlordModule } from "./modules/mobile-landlord/mobile-landlord.module";
import { DeedsModule } from "./modules/deeds/deeds.module";
import { PropertiesModule } from "./modules/properties/properties.module";
import { UnitsModule } from "./modules/units/units.module";
import { ContractsModule } from "./modules/contracts/contracts.module";
import { ContractDepositModule } from "./modules/contract-deposit/contract-deposit.module";
import { EjarModule } from "./modules/ejar/ejar.module";
import { ImportModule } from "./modules/import/import.module";
import { PaymentsModule } from "./modules/payments/payments.module";
import { BillingModule } from "./modules/billing/billing.module";
import { AdminModule } from "./modules/admin/admin.module";
import { ProfileModule } from "./modules/profile/profile.module";
import { LinkedAccountsModule } from "./modules/linked-accounts/linked-accounts.module";
import { OwnersModule } from "./modules/owners/owners.module";
import { TenantsModule } from "./modules/tenants/tenants.module";
import { MaintenanceModule } from "./modules/maintenance/maintenance.module";
import { FacilitiesModule } from "./modules/facilities/facilities.module";
import { CampaignsModule } from "./modules/campaigns/campaigns.module";
import { RentalOffersModule } from "./modules/rental-offers/rental-offers.module";
import { SupportModule } from "./modules/support/support.module";
import { TenantPortalModule } from "./modules/tenant-portal/tenant-portal.module";
import { ContactModule } from "./modules/contact/contact.module";
import { TeamModule } from "./modules/team/team.module";
import { InvoiceModule } from "./modules/invoice/invoice.module";
import { CompaniesModule } from "./modules/companies/companies.module";
import { LookupsModule } from "./modules/lookups/lookups.module";
import { PaymentConfirmationsModule } from "./modules/payment-confirmations/payment-confirmations.module";
import { NotificationsModule } from "./modules/notifications/notifications.module";
import { PackageModule } from "./modules/package/package.module";
import { SubscriptionModule } from "./modules/subscription/subscription.module";
import { RecurringBillingModule } from "./modules/subscription/recurring-billing.module";
import { BankTransferModule } from "./modules/subscription/bank-transfer.module";
import { DhamenBillingModule } from "./modules/subscription/dhamen-billing.module";
import { AuditModule } from "./modules/audit/audit.module";
import { ReportsModule } from "./modules/reports/reports.module";
import { ExpenseImportModule } from "./modules/expenses-import/expense-import.module";
import { OpsReportsModule } from "./modules/reports/ops/ops-reports.module";
import { NewsModule } from "./modules/news/news.module";
import { FinanceV2Module } from "./modules/finance-v2/finance-v2.module";
import { PlanTransitionModule } from "./modules/plan-transition/plan-transition.module";
import { LimitsModule } from "./modules/limits/limits.module";
import { DueEmailModule } from "./modules/due-email/due-email.module";
import { RerModule } from "./modules/rer/rer.module";
import { RegaModule } from "./modules/rega/rega.module";
import { AssistantModule } from "./modules/assistant/assistant.module";
import { CampaignModule } from "./modules/campaign/campaign.module";

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    /**
     * Global per-IP rate limit. Per-route limits (esp. OTP) are layered on top
     * via @Throttle() and the OtpThrottlerGuard with a per-(IP+target) tracker.
     */
    ThrottlerModule.forRoot({
      /**
       * `setHeaders: false` suppresses the `X-RateLimit-Limit-*`,
       * `-Remaining-*` and `-Reset-*` triple that every response carried.
       * Those headers published the exact state of each bucket to anyone
       * watching, which is precisely the feedback a credential-stuffing or
       * OTP-brute run needs to pace itself under the limit rather than
       * discovering it by being refused.
       *
       * It is off for EVERY response, not just unauthenticated ones. This
       * guard is an APP_GUARD and so runs before any route guard: at that
       * point "is this caller authenticated" can only be answered by looking
       * for an `Authorization` header, which the attacker also controls — a
       * bogus `Bearer x` would have bought the headers straight back. A
       * condition that the attacker can satisfy is not a condition.
       *
       * Note this is the OBJECT form of `forRoot`. The array form leaves the
       * guard's `commonOptions` empty (`throttler.guard.js` `onModuleInit`),
       * so a top-level `setHeaders` there would be silently ignored.
       *
       * `Retry-After` is not lost: `OtpThrottlerGuard` sets it on the 429
       * itself, under its standard un-suffixed name. It only ever reaches a
       * caller who has already been refused, and a client that backs off
       * correctly is the one thing here worth keeping.
       */
      setHeaders: false,
      throttlers: [
        // Every per-route `@Throttle({ default: ... })` was a no-op: the guard
        // looks the override up by bucket name and there was no bucket called
        // "default", so register/reset-password/OTP-verify fell back to the
        // loose global limits. Sized to match `long`, so nothing undecorated
        // gets newly restricted.
        { name: "default", ttl: 3600_000, limit: 2000 },
        { name: "short",  ttl: 1000,    limit: 20  },     // burst: 20 req/sec
        { name: "medium", ttl: 60_000,  limit: 120 },     // sustained: 120 req/min
        { name: "long",   ttl: 3600_000, limit: 2000 },   // 2000 req/hour
      ],
    }),
    DatabaseModule,
    // Global, and imported early: the exception filter, the request middleware
    // and every service that wants to record something all resolve
    // AppLogService from here.
    LoggingModule,
    TwilioModule,
    SmsModule,
    EmailModule,
    UploadsModule,
    HealthModule,
    AuthModule,
    StatsModule,
    DashboardModule,
    MobileLandlordModule,
    DeedsModule,
    PropertiesModule,
    UnitsModule,
    ContractsModule,
    ContractDepositModule,
    EjarModule,
    ImportModule,
    PaymentsModule,
    BillingModule,
    PaymentConfirmationsModule,
    NotificationsModule,
    AdminModule,
    CampaignModule,
    ProfileModule,
    LinkedAccountsModule,
    OwnersModule,
    TenantsModule,
    MaintenanceModule,
    FacilitiesModule,
    CampaignsModule,
    RentalOffersModule,
    SupportModule,
    TenantPortalModule,
    ContactModule,
    TeamModule,
    InvoiceModule,
    CompaniesModule,
    LookupsModule,
    PackageModule,
    SubscriptionModule,
    RecurringBillingModule,
    BankTransferModule,
    DhamenBillingModule,
    AuditModule,
    OpsReportsModule,
    ReportsModule,
    ExpenseImportModule,
    NewsModule,
    FinanceV2Module,
    PlanTransitionModule,
    LimitsModule,
    DueEmailModule,
    RerModule,
    RegaModule,
    AssistantModule,
  ],
  providers: [
    // OtpThrottlerGuard extends ThrottlerGuard with two improvements: (1) it
    // honors the OTP_DEV_BYPASS env flag, (2) for OTP-style requests it tracks
    // per (IP + email/phone/identifier) instead of per-IP only. It's a strict
    // superset for non-OTP routes (falls back to IP-only tracking when no
    // identifier is in the body).
    { provide: APP_GUARD, useClass: OtpThrottlerGuard },
    // Catch-all. Deliberately does NOT change any existing status or body — it
    // replies through BaseExceptionFilter and delegates a ZodError to the same
    // builder ZodExceptionFilter uses. What it adds is the request context and
    // a row in `app_logs` that outlives the container.
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
  ],
})
export class AppModule implements NestModule {
  /**
   * One access log line per request, on every route — including the ones that
   * never reach a controller, which is exactly where a 404 or a rejected body
   * used to disappear without trace. It also opens the AsyncLocalStorage
   * context, so it must run before anything that might want to log.
   */
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestLogMiddleware).forRoutes("*");
  }
}
