import { Injectable, OnModuleDestroy, ServiceUnavailableException } from "@nestjs/common";
import { Pool } from "pg";
import { readRuntimeConfig } from "../../config/runtime-config.js";

export function xyzToTmsRow(zoom: number, y: number): number {
  return (1 << zoom) - 1 - y;
}

type StoredAsset = Readonly<{ content: Buffer; contentType: string; etag: string }>;
type StoredTile = Readonly<{ content: Buffer; etag: string }>;

@Injectable()
export class MapTileDatabaseService implements OnModuleDestroy {
  private readonly pool: Pool | undefined;

  constructor() {
    const connectionString = readRuntimeConfig().mapTilesDatabaseUrl;
    if (connectionString) this.pool = new Pool({ connectionString, max: 2, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 5_000 });
  }

  async tile(z: number, x: number, y: number): Promise<StoredTile | undefined> {
    const row = await this.queryOne<{ tile_data: Buffer; etag: string }>(
      "SELECT tile_data, md5(tile_data) AS etag FROM map_tiles WHERE zoom_level = $1 AND tile_column = $2 AND tile_row = $3",
      [z, x, xyzToTmsRow(z, y)]
    );
    return row ? { content: row.tile_data, etag: row.etag } : undefined;
  }

  async asset(path: string): Promise<StoredAsset | undefined> {
    const row = await this.queryOne<{ content: Buffer; content_type: string; etag: string }>(
      "SELECT content, content_type, etag FROM map_assets WHERE asset_path = $1",
      [path]
    );
    return row ? { content: row.content, contentType: row.content_type, etag: row.etag } : undefined;
  }

  async onModuleDestroy() {
    await this.pool?.end();
  }

  private async queryOne<T extends object>(sql: string, values: readonly unknown[]): Promise<T | undefined> {
    if (!this.pool) throw new ServiceUnavailableException("Map tile database is not configured.");
    const result = await this.pool.query<T>(sql, [...values]);
    return result.rows[0];
  }
}
