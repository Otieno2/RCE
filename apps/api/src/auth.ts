export type Role = 'owner_admin' | 'owner_viewer' | 'contractor_admin' | 'technician';

export type AuthContext = {
  userId: string;
  memberships: { orgId: string; role: Role }[];
  actingOrgId: string;
};

export type TokenVerifier = (
  authorizationHeader: string | undefined,
  actingOrgHeader?: string,
) => AuthContext | Promise<AuthContext>;

export class UnauthorizedError extends Error {
  constructor(message = 'missing or invalid credentials') {
    super(message);
  }
}

const DEV_PREFIX = 'dev:';

export function devTokenVerifier(): TokenVerifier {
  return (header) => {
    if (!header?.startsWith(`Bearer ${DEV_PREFIX}`)) {
      throw new UnauthorizedError();
    }
    const parts = header.slice(`Bearer ${DEV_PREFIX}`.length).split(':');
    const [userId, actingOrgId, role] = parts;
    if (!userId || !actingOrgId || !role) throw new UnauthorizedError('malformed dev token');
    return {
      userId,
      actingOrgId,
      memberships: [{ orgId: actingOrgId, role: role as Role }],
    };
  };
}

export function roleOf(ctx: AuthContext): Role | undefined {
  return ctx.memberships.find((m) => m.orgId === ctx.actingOrgId)?.role;
}

export function requireRole(ctx: AuthContext, ...allowed: Role[]): Role {
  const role = roleOf(ctx);
  if (!role || !allowed.includes(role)) {
    const err = new Error('forbidden for this role') as Error & { statusCode?: number };
    err.statusCode = 403;
    throw err;
  }
  return role;
}
