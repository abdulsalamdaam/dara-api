import { BadRequestException, Body, Controller, Module, Post, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { IsEmail, IsInt, IsOptional, Matches } from "class-validator";
import { Type } from "class-transformer";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { SuperAdminGuard } from "../../common/guards/roles.guard";
import { riyadhToday } from "../../common/payment-status";
import { EmailModule } from "../email/email.module";
import { DueEmailService } from "./due-email.service";

class DueEmailTestDto {
  @Type(() => Number) @IsInt() userId!: number;
  /** Where the test goes — never the account's own address unless it is asked for. */
  @IsEmail() to!: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) date?: string;
}

/**
 * Super-admin check of the daily due-payments email: builds one account's
 * email for a date and sends it to `to`. Ignores the env gates and the
 * account's switch, writes no log row.
 */
@ApiTags("admin")
@ApiBearerAuth("user-jwt")
@Controller("admin/due-email")
@UseGuards(JwtAuthGuard, SuperAdminGuard)
class DueEmailAdminController {
  constructor(private readonly svc: DueEmailService) {}

  @Post("test")
  async test(@Body() body: DueEmailTestDto) {
    const date = body.date || riyadhToday();
    const [a] = await this.svc.accountsDue(date, body.userId);
    if (!a) throw new BadRequestException({ code: "NOTHING_DUE", message: `لا توجد دفعات مستحقة لهذا الحساب في ${date}` });
    const sent = await this.svc.send(a, date, body.to);
    return { date, userId: a.userId, payments: a.lines.length, sent };
  }
}

@Module({
  imports: [EmailModule],
  controllers: [DueEmailAdminController],
  providers: [DueEmailService],
  exports: [DueEmailService],
})
export class DueEmailModule {}
