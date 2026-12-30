import { BadRequestException, Body, Controller, ForbiddenException, Get, Inject, Param, Post, Query, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { Throttle } from "@nestjs/throttler";
import { z } from "zod/v4";
import { DRIZZLE, type Drizzle } from "../../database/database.module";
import { JwtAuthGuard, type AuthUser } from "../../common/guards/jwt-auth.guard";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { PermissionsGuard, RequirePermissions } from "../../common/permissions.decorator";
import { PERMISSIONS } from "../../common/permissions";
import { scopeId } from "../../common/scope";
import { accountPlan } from "../../common/account-plan";
import { resolvePackage } from "../../common/packages";
import { toLatinDigits } from "../../common/deed-number";
import { listQuerySchema } from "../../common/pagination";
import { RerInquiriesService } from "./rer.inquiries.service";

const realDate = (v: string) => { const d = new Date(`${v}T00:00:00Z`); return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(v); };
const digits = z.preprocess((v) => { const s = toLatinDigits(v); return typeof s === "string" ? s.replace(/\s/g, "") || null : s; }, z.string().regex(/^\d{1,20}$/, "أرقام فقط · Digits only").nullish());
const inquirySchema = z.object({
  kind: z.enum(["deed", "ownership", "portfolio"]),
  number: digits,
  registrationDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(realDate, "تاريخ التسجيل غير صحيح · Invalid registration date").nullish(),
  ownerId: z.number().int().positive().max(2147483647).nullish(),
  idNumber: digits,
  idType: z.number().int().nullish(),
  birthDate: z.string().regex(/^(1[34]|19|20)\d{2}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, "تاريخ الميلاد غير صحيح · Invalid birth date").nullish(),
  consent: z.boolean().optional(),
}).superRefine((v, ctx) => {
  if (v.kind === "portfolio") return;
  if (!v.number) ctx.addIssue({ code: "custom", path: ["number"], message: "رقم السجل العقاري مطلوب · The registry number is required" });
  else if (v.number.length === 12) ctx.addIssue({ code: "custom", path: ["number"], message: "هذا رقم صك وزارة العدل. أدخل رقم السجل العقاري · This is a Ministry of Justice deed number, not a registry number" });
});
const addSchema = z.object({ numbers: z.array(z.string().regex(/^\d{1,20}$/)).min(1).max(200) });

function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const p = schema.safeParse(raw);
  if (p.success) return p.data;
  const i = p.error.issues[0]!;
  // Only the message and field: the values can be someone's ID.
  throw new BadRequestException({ message: i.message, field: i.path.join(".") || undefined });
}
function rowId(v: string): number {
  const n = Number(v);
  if (!/^\d{1,10}$/.test(v) || n < 1 || n > 2147483647) throw new BadRequestException("معرف غير صالح · Invalid id");
  return n;
}

/**
 * «الاستعلامات العقارية»: deed details, ownership yes/no and an owner's titles, asked live from RER's
 * Verification service. Everything here needs deeds.write — an answer holds people's property data and
 * asking spends the account's monthly quota. Not in the tenant package.
 */
@ApiTags("rer")
@ApiBearerAuth("user-jwt")
@Controller("rer/inquiries")
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class RerInquiriesController {
  constructor(@Inject(DRIZZLE) private readonly db: Drizzle, private readonly svc: RerInquiriesService) {}

  private async account(user: AuthUser): Promise<number> {
    const id = scopeId(user);
    if (resolvePackage(await accountPlan(this.db, id)).key === "tenant") {
      throw new ForbiddenException("الاستعلامات العقارية غير متاحة في باقة المستأجر · Not in the tenant package");
    }
    return id;
  }

  @Get("meta")
  @RequirePermissions(PERMISSIONS.DEEDS_WRITE)
  async meta(@CurrentUser() user: AuthUser) {
    return this.svc.meta(await this.account(user));
  }

  @Get()
  @RequirePermissions(PERMISSIONS.DEEDS_WRITE)
  async list(@CurrentUser() user: AuthUser, @Query() raw: any) {
    const { page, pageSize } = listQuerySchema.parse(raw);
    const kind = ["deed", "ownership", "portfolio"].includes(raw?.kind) ? raw.kind : undefined;
    return this.svc.list(await this.account(user), { page, pageSize, kind });
  }

  @Get(":id")
  @RequirePermissions(PERMISSIONS.DEEDS_WRITE)
  async one(@CurrentUser() user: AuthUser, @Param("id") id: string) {
    return this.svc.one(await this.account(user), rowId(id));
  }

  /** Asks RER and saves the answer. A failure or "no such record" is not deducted from the quota. */
  @Post()
  @RequirePermissions(PERMISSIONS.DEEDS_WRITE)
  @Throttle({ default: { limit: 15, ttl: 60_000 } })
  async run(@CurrentUser() user: AuthUser, @Body() raw: any) {
    const body = parse(inquirySchema, raw);
    const account = await this.account(user);
    return this.svc.one(account, await this.svc.run(account, user.id, body));
  }

  /** Adds titles of a saved answer to the account's deeds (`{ numbers }`). No RER call. */
  @Post(":id/deeds")
  @RequirePermissions(PERMISSIONS.DEEDS_WRITE)
  async addDeeds(@CurrentUser() user: AuthUser, @Param("id") id: string, @Body() raw: any) {
    return this.svc.addDeeds(await this.account(user), rowId(id), parse(addSchema, raw).numbers);
  }
}
