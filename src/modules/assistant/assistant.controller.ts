import { Body, CanActivate, Controller, ExecutionContext, ForbiddenException, Get, Injectable, Param, ParseIntPipe, Post, Query, Req, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import type { Request } from "express";
import { JwtAuthGuard, type AuthUser } from "../../common/guards/jwt-auth.guard";
import { AssistantService } from "./assistant.service";

/**
 * Dara staff only: super_admin and admin_viewer, as top-level accounts (never a customer's employee).
 * admin_viewer may POST here — but the only thing a POST writes is that person's own chat; the
 * assistant itself has no tool that changes Dara's data.
 */
@Injectable()
export class AssistantStaffGuard implements CanActivate {
  canActivate(ctx: ExecutionContext): boolean {
    const u = ctx.switchToHttp().getRequest<Request & { user?: AuthUser }>().user;
    if (!u || !["super_admin", "admin_viewer"].includes(u.role)) throw new ForbiddenException("Forbidden");
    if (u.ownerUserId != null || u.ownerScopeId != null) throw new ForbiddenException("Forbidden");
    return true;
  }
}

@ApiTags("admin")
@ApiBearerAuth("user-jwt")
@Controller("admin/assistant")
@UseGuards(JwtAuthGuard, AssistantStaffGuard)
export class AssistantController {
  constructor(private readonly svc: AssistantService) {}

  private me(req: Request & { user?: AuthUser }) {
    const u = req.user!;
    return { id: u.id, role: u.role, email: u.email };
  }

  @Get("config")
  config(@Req() req: any) { return this.svc.config(this.me(req)); }

  @Get("usage")
  usage(@Req() req: any) { return this.svc.usage(this.me(req)); }

  /** `scope=all` lists every staff member's chats — super_admin only; anyone else gets their own. */
  @Get("sessions")
  sessions(@Req() req: any, @Query("scope") scope?: string) {
    return this.svc.listSessions(this.me(req), scope === "all" ? "all" : "mine");
  }

  @Post("sessions")
  create(@Req() req: any, @Body() body: any) { return this.svc.createSession(this.me(req), body?.text); }

  @Get("sessions/:id")
  session(@Req() req: any, @Param("id", ParseIntPipe) id: number) { return this.svc.getSession(this.me(req), id); }

  @Post("sessions/:id/messages")
  message(@Req() req: any, @Param("id", ParseIntPipe) id: number, @Body() body: any) {
    return this.svc.postMessage(this.me(req), id, body?.text);
  }

  @Get("files/:id")
  file(@Req() req: any, @Param("id", ParseIntPipe) id: number) { return this.svc.getFile(this.me(req), id); }
}
