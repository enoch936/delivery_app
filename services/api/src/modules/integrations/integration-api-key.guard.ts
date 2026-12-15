import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from "@nestjs/common";
import { createHash } from "node:crypto";
import { DatabaseService } from "../../database/database.service.js";

export type IntegrationRequest = { integration?: { keyId: string; name: string; scopes: string[] } };

@Injectable()
export class IntegrationApiKeyGuard implements CanActivate {
  constructor(private readonly database: DatabaseService) {}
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
    return true;
  }
}
