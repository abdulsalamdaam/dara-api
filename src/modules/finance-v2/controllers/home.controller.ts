import { Controller, Get, Query, Req, UseGuards } from "@nestjs/common";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { scopeId } from "../../../common/scope";
import { FinanceV2Guard, RequireCapability, type Fv2Request } from "../finance-v2.guard";
import { FinanceHomeService } from "../home/home.service";

/**
 * The Accounting home (accountant report §6, screens 01 / 09). 404 while the flag is off; the view capability is
 * required; owner-mobile tokens are refused (FinanceV2Guard).
 */
@Controller("finance/v2")
@UseGuards(JwtAuthGuard, FinanceV2Guard)
export class FinanceV2HomeController {
  constructor(private readonly home: FinanceHomeService) {}

  /** ?lang&asOf — the cards, the to-do list, the recent movements and the sidebar badges, in one response. */
  @Get("home")
  @RequireCapability("view")
  get(@Req() req: Fv2Request, @Query() q: any) {
    return this.home.home(scopeId(req.user!), q);
  }
}
