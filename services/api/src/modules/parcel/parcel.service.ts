import { Injectable } from "@nestjs/common";
import { DatabaseService } from "../../database/database.service.js";

@Injectable()
export class ParcelService {
  constructor(private readonly database: DatabaseService) {}

  /** Placeholder for future P2P parcel flows (skeleton). */
  async ping(): Promise<{ ok: true }> {
    // Touch DB lightly to ensure wiring compiles; no-op read.
    await this.database.query("SELECT 1 as ok");
    return { ok: true };
  }
}
