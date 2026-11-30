import { Module } from "@nestjs/common";
import { FinanceV2CoreModule } from "./finance-v2-core.module";
import { ChartService } from "./chart.service";
import { FinanceSetupService } from "./setup.service";
import { FinanceV2AdminService } from "./admin.service";
import { LedgerResetService } from "./ledger-reset.service";
import { FinanceV2Guard } from "./finance-v2.guard";
import { FinanceV2StatusController } from "./controllers/status.controller";
import { FinanceV2SettingsController } from "./controllers/settings.controller";
import { FinanceSettingsService } from "./settings.service";
import { FinanceV2AccountsController } from "./controllers/accounts.controller";
import { FinanceV2AdminController } from "./controllers/admin.controller";
import { FinanceV2PostingErrorsController } from "./controllers/posting-errors.controller";
import { PostingEngine } from "./posting.engine";
import { PostingWorker } from "./posting-worker.service";
import { PostingErrorsService } from "./posting-errors.service";
import { LedgerStartService } from "./ledger-start.service";
import { RecognizerService } from "./recognizer.service";
import { FinanceV2HooksModule } from "./hooks/hooks.module";
import { FinanceV2Hooks } from "./hooks/hooks.service";
import { BackfillService } from "./backfill/backfill.service";
import { ManualJournalsService } from "./manual-journals.service";
import { TrustTransferService } from "./trust-transfer.service";
import { JournalQueryService } from "./journal-query.service";
import { PeriodCloseService } from "./period-close.service";
import { VatReturnsService } from "./vat-returns.service";
import { FinanceV2JournalController } from "./controllers/journal.controller";
import { FinanceV2ManualJournalsController, FinanceV2OpeningBalancesController } from "./controllers/manual-journals.controller";
import { FinanceV2PeriodsController } from "./controllers/periods.controller";
import { FinanceV2VatReturnsController } from "./controllers/vat-returns.controller";
import { FinanceV2CoreReportsController } from "./controllers/reports-core.controller";
import { CoreReportsService } from "./reports/core-reports.service";
import { FinanceV2SubReportsController } from "./controllers/reports-sub.controller";
import { VatReportService } from "./reports/vat-report.service";
import { ArAgingService } from "./reports/aging.service";
import { StatementsService } from "./reports/statements.service";
import { ReconciliationService } from "./reports/reconciliation.service";
import { FinanceV2AcctReportsController } from "./controllers/reports-acct.controller";
import { AcctReportsService } from "./reports/acct-reports.service";
import { FinanceV2AgencyReportsController } from "./controllers/reports-agency.controller"; // accountant phase 2/3: R1–R4
import { AgencyReportsService } from "./reports/agency-reports.service"; // accountant phase 2/3: R1–R4
import { legacyAccountingProvider } from "./reports/legacy-accounting";
import { FinanceV2BugsController } from "./controllers/bugs.controller";
import { FinanceV2Tier1Controller } from "./controllers/tier1.controller";
import { FinanceV2Tier2Controller } from "./controllers/tier2.controller";
import { BankAccountsService } from "./tier1/bank-accounts.service";
import { AccountTransferService } from "./tier1/account-transfer.service";
import { ExpensesV2Service } from "./tier1/expenses-v2.service";
import { TenantCreditsService } from "./tier1/tenant-credits.service";
import { LandlordPayoutsService } from "./tier1/landlord-payouts.service";
import { BankRecService } from "./tier2/bank-rec.service";
import { RemindersService } from "./tier2/reminders.service";
import { DryRunReminderSender, REMINDER_SENDER } from "./tier2/reminder-sender";
import { FinanceV2Tier3Controller } from "./controllers/tier3.controller";
import { ApService } from "./tier3/ap.service";
import { JournalExportService } from "./tier3/journal-export.service";
import { ControlChecksService } from "./controls.service";
import { FinanceV2ControlsController } from "./controllers/controls.controller";
import { AutoInvoiceService } from "./auto-invoice/auto-invoice.service";
import { FinanceV2AutoInvoiceController } from "./controllers/auto-invoice.controller";
import { FinanceV2AssetsController } from "./controllers/assets.controller";
import { AssetsService } from "./assets/assets.service";
import { DepreciationJobService } from "./assets/depreciation-job.service";
import { CommissionRunService } from "./commission-run.service";
import { commissionIssuerProvider } from "./commission-issuer";
import { FinanceV2CommissionController } from "./controllers/commission.controller";
import { FinanceV2InstallmentsController } from "./controllers/installments.controller";
import { InstallmentDocsService } from "./installment-docs.service";
import { FinanceV2AutoProvisionService } from "./auto-provision.service";
import { ModeMigrationService } from "./mode-migration.service";
import { FinanceV2HomeController } from "./controllers/home.controller"; // accountant phase 2: the Accounting home
import { FinanceHomeService } from "./home/home.service";
import { FinanceV2ScreensController } from "./controllers/screens.controller"; // accountant phase 2/3 screens
import { Fv2ScreensService } from "./screens/screens.service"; // accountant phase 2/3 screens

/**
 * Finance v2 (beta): controllers and services behind the per-account
 * `finance_v2` flag. DESIGN docs/finance-v2/DESIGN.md. Everything under
 * /api/finance/v2 except /status answers 404 while the flag is off.
 */
@Module({
  imports: [FinanceV2CoreModule, FinanceV2HooksModule],
  controllers: [
    FinanceV2StatusController, FinanceV2SettingsController, FinanceV2AccountsController, FinanceV2AdminController, FinanceV2PostingErrorsController,
    FinanceV2JournalController, FinanceV2ManualJournalsController, FinanceV2OpeningBalancesController, FinanceV2PeriodsController,
    FinanceV2VatReturnsController, FinanceV2CoreReportsController, FinanceV2SubReportsController,
    FinanceV2BugsController, FinanceV2Tier1Controller, FinanceV2Tier2Controller, FinanceV2Tier3Controller,
    FinanceV2ControlsController,
    FinanceV2AcctReportsController,
    FinanceV2AgencyReportsController, // accountant phase 2/3: R1–R4
    FinanceV2AutoInvoiceController,
    FinanceV2AssetsController, // fixed assets (§8.5)
    FinanceV2CommissionController,
    FinanceV2InstallmentsController, // accountant #3/#6/#7: installments screen
    FinanceV2HomeController, // accountant phase 2: GET /finance/v2/home
    FinanceV2ScreensController, // accountant phase 2/3: landlords, landlord page, document view, monthly close
  ],
  providers: [
    ChartService, FinanceSetupService, FinanceV2AdminService, LedgerResetService, FinanceV2Guard,
    PostingEngine, PostingWorker, PostingErrorsService, LedgerStartService, RecognizerService,
    BackfillService, ManualJournalsService, TrustTransferService, JournalQueryService, PeriodCloseService, VatReturnsService,
    CoreReportsService, VatReportService, ArAgingService, StatementsService, ReconciliationService, legacyAccountingProvider,
    BankAccountsService, AccountTransferService, ExpensesV2Service, TenantCreditsService, BankRecService, RemindersService,
    LandlordPayoutsService, // the landlord payout's سند صرف (accountant 15 Oct 2026)
    ApService, JournalExportService, FinanceSettingsService,
    ControlChecksService,
    AcctReportsService,
    AgencyReportsService, // accountant phase 2/3: R1–R4
    AutoInvoiceService,
    AssetsService, DepreciationJobService, // fixed assets (§8.5)
    CommissionRunService, commissionIssuerProvider,
    InstallmentDocsService, // accountant #3: rent receipt from the installments screen
    FinanceV2AutoProvisionService, // on by default for plan-entitled accounts (auto-provision.service.ts)
    FinanceHomeService, // accountant phase 2: the Accounting home
    Fv2ScreensService, // accountant phase 2/3 screens
    ModeMigrationService, // plan transitions: automatic Owner → Manager rebuild (archived, restorable)
    // Tier 2 reminders: the ONLY sender binding is the dry run (DESIGN §8.3 b); nothing is ever sent.
    { provide: REMINDER_SENDER, useClass: DryRunReminderSender },
  ],
  exports: [PostingEngine, PostingWorker, LedgerStartService, RecognizerService, BackfillService, ModeMigrationService, LedgerResetService, ExpensesV2Service],
})
export class FinanceV2Module {
  // Cash basis (0094) and the import catch-up: the global hooks module cannot import the recognizer or the worker
  // (they live here), so they are handed over.
  constructor(hooks: FinanceV2Hooks, recognizer: RecognizerService, worker: PostingWorker) {
    hooks.recognizer = recognizer;
    hooks.worker = worker;
  }
}
