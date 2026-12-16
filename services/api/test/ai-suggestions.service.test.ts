import "reflect-metadata";
import assert from "node:assert/strict";
import test from "node:test";
import { AiSuggestionsService } from "../src/modules/ai-suggestions/ai-suggestions.service.js";
import type { RuntimeConfig } from "../src/config/runtime-config.js";
import { readRuntimeConfig } from "../src/config/runtime-config.js";

const config: RuntimeConfig = readRuntimeConfig({ NODE_ENV: "test" });

function service(options?: {
  membership?: Record<string, unknown>;
  ticket?: Record<string, unknown>;
  messages?: Array<{ body: string }>;
  audit?: (input: any) => Promise<void>;
}) {
  const membership = options?.membership ?? { merchantId: "merchant-1", role: "owner", permissions: [], merchantName: "Test", commissionBps: 0, isActive: true };
  const records: any[] = [];
  const merchant = { membership: async () => membership } as any;
  const database = {
    query: async (sql: string) => {
      if (sql.includes("FROM support_tickets")) return { rows: [options?.ticket ?? { id: "ticket-1", subject: "Order delay", description: "Phone +251911111111 email a@b.com", category: "delivery", priority: "HIGH", status: "OPEN" }] };
      if (sql.includes("FROM support_messages")) return { rows: options?.messages ?? [{ body: "Still waiting" }] };
      return { rows: [] };
    }
  } as any;
  const audit = { record: options?.audit ?? (async (input: any) => { records.push(input); }) } as any;
  return { service: new AiSuggestionsService(database, merchant, audit, config), records };
}

test("AI product drafts enforce catalog permission and return reviewed fallback output", async () => {
  const { service: ai, records } = service();
  const result = await ai.draftProduct("user-1", { displayName: "Shiro powder", category: "Grocery", features: ["stone ground", "fresh"], tone: "warm", language: "en" }, "req-1");
  assert.equal(result.fallbackUsed, true);
  assert.equal(result.provider, "local-rules");
  assert.ok(result.title.includes("Shiro powder"));
  assert.ok(result.bullets.length >= 2);
  assert.equal(records.length, 1);
  assert.equal(records[0].action, "ai.product_description_draft_generated");
});

test("AI product drafts deny merchants without catalog permission", async () => {
  const { service: ai } = service({ membership: { merchantId: "merchant-1", role: "staff", permissions: [], merchantName: "Test", commissionBps: 0, isActive: true } });
  await assert.rejects(() => ai.draftProduct("user-1", { displayName: "Shiro powder", tone: "warm", language: "en" }, null), /Catalog permission/);
});

test("AI support drafts redact direct identifiers from ticket context", async () => {
  const { service: ai, records } = service();
  const result = await ai.draftSupportReply("user-1", "ticket-1", { tone: "warm", language: "en" }, "req-2");
  assert.equal(result.fallbackUsed, true);
  assert.doesNotMatch(JSON.stringify(result), /\+251911111111|a@b\.com/);
  assert.equal(records[0].action, "ai.support_reply_draft_generated");
});
