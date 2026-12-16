import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from "@nestjs/common";
import { createHash } from "node:crypto";
import { AuditService } from "../../common/audit.service.js";
import { DatabaseService } from "../../database/database.service.js";

export type IntegrationRequest = { integration?: { keyId: string; name: string; scopes: string[] } };

@Injectable()
export class IntegrationApiKeyGuard implements CanActivate {
  private readonly auditThrottle = new Map<string, number>();
  constructor(private readonly database: DatabaseService, private readonly audit: AuditService) {}
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<any & IntegrationRequest>();
    const raw = request.headers["x-api-key"];
    const key = typeof raw === "string" ? raw.trim() : Array.isArray(raw) ? String(raw[0] ?? "").trim() : "";
    if (!key) throw new UnauthorizedException("Missing API key.");
    const prefix = key.slice(0, 12);
    const secretHash = createHash("sha256").update(key).digest("hex");
    const result = await this.database.query<{ id: string; name: string; scopes: string[] | null }>(
      `UPDATE integration_api_keys SET last_used_at = now()
       WHERE key_prefix = $1 AND secret_hash = $2 AND status = 'active'
       RETURNING id, name, scopes`,
      [prefix, secretHash]
    );
    const row = result.rows[0];
    if (!row) throw new UnauthorizedException("Invalid API key.");
    request.integration = { keyId: row.id, name: row.name, scopes: Array.isArray(row.scopes) ? row.scopes : [] };
    const now = Date.now();
    const lastAudit = this.auditThrottle.get(row.id) ?? 0;
    if (now - lastAudit > 15 * 60 * 1000) {
      this.auditThrottle.set(row.id, now);
      await this.audit.record({ actorUserId: null, action: "integration.api_key_used", entityType: "integration_api_key", entityId: row.id, requestId: typeof request.id === "string" ? request.id : null, metadata: { name: row.name, path: typeof request.url === "string" ? request.url.split("?")[0] : null } }).catch(() => undefined);
    }
    return true;
  }
}
