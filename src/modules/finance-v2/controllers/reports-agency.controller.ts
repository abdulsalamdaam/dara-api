import { Controller, Get, Query, Req, UseGuards } from "@nestjs/common";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { scopeId } from "../../../common/scope";
import { FinanceV2Guard, RequireCapability, type Fv2Request } from "../finance-v2.guard";
import { AgencyReportsService } from "../reports/agency-reports.service";

/**
 * The accountant's phase 2/3 reports (R1–R4): landlord dues, the trust
 * account breakdown, commissions and expected collections. Same rules as
 * every v2 report: 404 while the flag is off (FinanceV2Guard), the view
 * capability is required, and every query is scoped to scopeId(user).
 * R1–R3 answer the plan-upgrade 403 on a plan without commission (عقاري).
 */
@Controller("finance/v2/reports")
@UseGuards(JwtAuthGuard, FinanceV2Guard)
export class FinanceV2AgencyReportsController {
  constructor(private readonly reports: AgencyReportsService) {}

  /** R1 ?asOf&ownerId&propertyId&onlyDue&monthly&lang */
  @Get("landlord-dues")
  @RequireCapability("view")
  landlordDues(@Req() req: Fv2Request, @Query() q: any) {
    return this.reports.landlordDues(scopeId(req.user!), q);
  }

  /** R2 ?asOf&bankAccountId&lang */
  @Get("trust-breakdown")
  @RequireCapability("view")
  trustBreakdown(@Req() req: Fv2Request, @Query() q: any) {
    return this.reports.trustBreakdown(scopeId(req.user!), q);
  }

  /** R3 ?year&ownerId&status&lang */
  @Get("commissions")
  @RequireCapability("view")
  commissions(@Req() req: Fv2Request, @Query() q: any) {
    return this.reports.commissions(scopeId(req.user!), q);
  }

  /** R4 ?asOf&ownerId&propertyId&lang */
  @Get("expected-collections")
  @RequireCapability("view")
  expectedCollections(@Req() req: Fv2Request, @Query() q: any) {
    return this.reports.expectedCollections(scopeId(req.user!), q);
  }
}
