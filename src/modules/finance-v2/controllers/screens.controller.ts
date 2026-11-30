import { Controller, Get, Param, Query, Req, UseGuards } from "@nestjs/common";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { scopeId } from "../../../common/scope";
import { FinanceV2Guard, RequireCapability, type Fv2Request } from "../finance-v2.guard";
import { Fv2ScreensService } from "../screens/screens.service";

/**
 * Accountant phase 2/3 screens (report 30 Nov 2026): the landlords list (02), the landlord page (03), the
 * document view (06) and the monthly close (07). Read-only; 404 while the flag is off, `view` required.
 */
@Controller("finance/v2")
@UseGuards(JwtAuthGuard, FinanceV2Guard)
export class FinanceV2ScreensController {
  constructor(private readonly screens: Fv2ScreensService) {}

  /** Every agent landlord: collected, expenses, paid out, due (Σ = 2121), expected commission, available; trust and commission cards. */
  @Get("landlords-overview")
  @RequireCapability("view")
  landlords(@Req() req: Fv2Request) {
    return this.screens.landlords(scopeId(req.user!));
  }

  /** One landlord: header, figures, this month, properties and contracts, monthly 2121 summary, commissions, activity. */
  @Get("landlords-overview/:ownerId")
  @RequireCapability("view")
  landlord(@Req() req: Fv2Request, @Param("ownerId") ownerId: string) {
    return this.screens.landlord(scopeId(req.user!), ownerId);
  }

  /** Screen 05: a card per active bank / cash account (balance, in / out this month, last reconciliation) and the trust breakdown. */
  @Get("banks-overview")
  @RequireCapability("view")
  banks(@Req() req: Fv2Request) {
    return this.screens.banks(scopeId(req.user!));
  }

  /** :period = YYYY-MM — the eight close steps and where each stands (from the services that own them). */
  @Get("month-close/:period")
  @RequireCapability("view")
  monthClose(@Req() req: Fv2Request, @Param("period") period: string) {
    return this.screens.monthClose(scopeId(req.user!), period);
  }

  /** ?entryId | ?documentId (simple_invoices) | ?sourceType&sourceId — the document, its journal entry, related documents, activity. */
  @Get("document-view")
  @RequireCapability("view")
  document(@Req() req: Fv2Request, @Query() q: any) {
    return this.screens.document(scopeId(req.user!), q);
  }
}
