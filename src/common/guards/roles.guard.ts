import { CanActivate, ExecutionContext, ForbiddenException, Injectable, mixin, Type } from "@nestjs/common";
import type { Request } from "express";
import type { AuthUser } from "./jwt-auth.guard";

export function RolesGuard(...allowed: Array<AuthUser["role"]>): Type<CanActivate> {
  @Injectable()
  class MixinRoles implements CanActivate {
    canActivate(ctx: ExecutionContext): boolean {
      const req = ctx.switchToHttp().getRequest<Request & { user?: AuthUser }>();
      if (!req.user) throw new ForbiddenException("Forbidden");
      if (!allowed.includes(req.user.role)) throw new ForbiddenException("Forbidden");
      // Platform roles belong to top-level staff accounts only — never to an
      // employee under a customer account, never to an owner-mobile token.
      // JwtAuthGuard already refuses a staff key on such a row; this is the
      // second lock on the door that matters most.
      if (req.user.ownerUserId != null || req.user.ownerScopeId != null) throw new ForbiddenException("Forbidden");
      return true;
    }
  }
  return mixin(MixinRoles);
}

export const AdminGuard = RolesGuard("admin", "super_admin");
const SuperAdminOnly = RolesGuard("super_admin");
const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * The admin console's guard. `super_admin` gets everything; `admin_viewer`
 * (Dara staff with view-only access) gets the same routes for reading only,
 * and any change is refused.
 */
@Injectable()
export class SuperAdminGuard implements CanActivate {
  private readonly inner = new SuperAdminOnly();
  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest<Request & { user?: AuthUser }>();
    if (req.user?.role === "admin_viewer") {
      if (req.user.ownerUserId != null || req.user.ownerScopeId != null) throw new ForbiddenException("Forbidden");
      if (!READ_METHODS.has(String(req.method).toUpperCase())) {
        throw new ForbiddenException({ error: "حسابك للاطلاع فقط، لا يمكنه إجراء تعديلات", code: "VIEW_ONLY" });
      }
      return true;
    }
    return (this.inner as CanActivate).canActivate(ctx) as boolean;
  }
}
