import "reflect-metadata";
import assert from "node:assert/strict";
import test from "node:test";
import { ValidationPipe } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { FastifyAdapter, NestFastifyApplication } from "@nestjs/platform-fastify";
import pg from "pg";

const databaseUrl = process.env.DATABASE_URL;

// This focused Nest app does not use the shared test app helper, so configure
// its development-only OTP provider explicitly before importing AuthModule.
process.env.NODE_ENV = "development";
process.env.OTP_PROVIDER = "development";
process.env.OTP_DEVELOPMENT_CODE = "123456";
process.env.AUTH_TOKEN_SECRET = "integration-test-secret-value-at-least-32-chars";

async function createApp(): Promise<NestFastifyApplication> {
  const { DatabaseModule } = await import("../src/database/database.module.js");
  const { CommonModule } = await import("../src/common/common.module.js");
  const { AuthModule } = await import("../src/modules/auth/auth.module.js");
  const { NotificationsModule } = await import("../src/modules/notifications/notifications.module.js");
  const { SupportModule } = await import("../src/modules/support/support.module.js");
  const app = await NestFactory.create<NestFastifyApplication>(
    { module: class SupportTestModule {}, imports: [DatabaseModule, CommonModule, AuthModule, NotificationsModule, SupportModule] },
    new FastifyAdapter({ logger: false }),
    { bufferLogs: true }
  );
  app.setGlobalPrefix("api");
  app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }));
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  return app;
}

async function api(app: NestFastifyApplication, method: string, url: string, opts: { token?: string; payload?: unknown } = {}) {
  return app.inject({ method: method as any, url, headers: { ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}), ...(opts.payload ? { "content-type": "application/json" } : {}) }, payload: opts.payload as any });
}
function randomPhone() { return `+2519${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`; }
async function createSession(app: NestFastifyApplication, phoneE164: string) {
  const request = await api(app, "POST", "/api/v1/auth/otp/request", { payload: { phoneE164 } });
  assert.equal(request.statusCode, 202, request.body);
  const challengeId = (request.json() as { challengeId: string }).challengeId;
  const verify = await api(app, "POST", "/api/v1/auth/otp/verify", { payload: { phoneE164, challengeId, code: process.env.OTP_DEVELOPMENT_CODE ?? "123456" } });
  assert.equal(verify.statusCode, 201, verify.body);
  return verify.json() as { accessToken: string; user: { id: string } };
}

test("support API: create/upload/reply/admin status/reopen/rate (live DB, support-only app)", { skip: !process.env.DATABASE_URL }, async () => {
  const db = new pg.Client({ connectionString: databaseUrl, ssl: databaseUrl?.includes("sslmode=require") ? { rejectUnauthorized: false } : undefined });
  await db.connect();
  const app = await createApp();
  try {
    const session = await createSession(app, randomPhone());
    const categories = await api(app, "GET", "/api/v1/support/categories", { token: session.accessToken });
    assert.equal(categories.statusCode, 200, categories.body);
    const catBody = categories.json() as { items: Array<{ code: string; subcategories?: Array<{ code: string }> }> };
    const category = catBody.items[0]!.code;
    const subcategory = catBody.items[0]!.subcategories?.[0]?.code;
    const upload = await api(app, "POST", "/api/v1/support/attachments", { token: session.accessToken, payload: { fileName: "note.txt", contentType: "text/plain", dataBase64: Buffer.from("hello support", "utf8").toString("base64") } });
    assert.equal(upload.statusCode, 201, upload.body);
    const attachment = upload.json() as { id: string };
    const created = await api(app, "POST", "/api/v1/support/tickets", { token: session.accessToken, payload: { subject: "Need help with delivery", category, subcategory, priority: "NORMAL", message: "My delivery is late.", attachmentIds: [attachment.id] } });
    assert.equal(created.statusCode, 201, created.body);
    const ticket = created.json() as { id: string };
    const detail = await api(app, "GET", `/api/v1/support/tickets/${ticket.id}`, { token: session.accessToken });
    assert.equal(detail.statusCode, 200, detail.body);
    const detailBody = detail.json() as { messages?: Array<{ attachments?: Array<{ id: string }> }> };
    assert.ok((detailBody.messages ?? []).some((m) => (m.attachments ?? []).some((a) => a.id === attachment.id)));
    const download = await api(app, "GET", `/api/v1/support/attachments/${attachment.id}`, { token: session.accessToken });
    assert.equal(download.statusCode, 200, download.body);
    assert.equal(download.body, "hello support");
    const reply = await api(app, "POST", `/api/v1/support/tickets/${ticket.id}/messages`, { token: session.accessToken, payload: { body: "Any update please?" } });
    assert.equal(reply.statusCode, 201, reply.body);
    const admin = await createSession(app, randomPhone());
    await db.query(`INSERT INTO user_role_assignments (user_id, role) VALUES ($1,'admin') ON CONFLICT DO NOTHING`, [admin.user.id]);
    const resolved = await api(app, "PATCH", `/api/v1/admin/support/tickets/${ticket.id}/status`, { token: admin.accessToken, payload: { status: "RESOLVED", resolutionNote: "Resolved by support." } });
    assert.equal(resolved.statusCode, 200, resolved.body);
    const rate = await api(app, "POST", `/api/v1/support/tickets/${ticket.id}/rating`, { token: session.accessToken, payload: { rating: 5, comment: "Great help" } });
    assert.equal(rate.statusCode, 201, rate.body);
    const reopen = await api(app, "POST", `/api/v1/support/tickets/${ticket.id}/reopen`, { token: session.accessToken, payload: { note: "Issue came back" } });
    assert.equal(reopen.statusCode, 201, reopen.body);
    const stranger = await createSession(app, randomPhone());
    const forbidden = await api(app, "GET", `/api/v1/support/tickets/${ticket.id}`, { token: stranger.accessToken });
    assert.equal(forbidden.statusCode, 403, forbidden.body);
  } finally {
    await app.close();
    await db.end();
  }
});

test("support hardening: pagination, read state, rate limits, SLA dedupe (live DB)", { skip: !process.env.DATABASE_URL }, async () => {
  const db = new pg.Client({ connectionString: databaseUrl, ssl: databaseUrl?.includes("sslmode=require") ? { rejectUnauthorized: false } : undefined });
  await db.connect();
  const app = await createApp();
  let originalSla: Record<string, unknown> | null = null;
  let adminAccessToken = "";
  try {
    const customer = await createSession(app, randomPhone());
    const admin = await createSession(app, randomPhone());
    adminAccessToken = admin.accessToken;
    await db.query(`INSERT INTO user_role_assignments (user_id, role) VALUES ($1,'admin') ON CONFLICT DO NOTHING`, [admin.user.id]);
    const categories = await api(app, "GET", "/api/v1/support/categories", { token: customer.accessToken });
    assert.equal(categories.statusCode, 200, categories.body);
    const category = (categories.json() as { items: Array<{ code: string }> }).items[0]!.code;

    const badUpload = await api(app, "POST", "/api/v1/support/attachments", { token: customer.accessToken, payload: { fileName: "broken.jpg", contentType: "image/jpeg", dataBase64: Buffer.from("not a jpeg", "utf8").toString("base64") } });
    assert.equal(badUpload.statusCode, 400, badUpload.body);
    const goodUpload = await api(app, "POST", "/api/v1/support/attachments", { token: customer.accessToken, payload: { fileName: "notes.txt", contentType: "text/plain", dataBase64: Buffer.from("recovery works", "utf8").toString("base64") } });
    assert.equal(goodUpload.statusCode, 201, goodUpload.body);

    const created = await api(app, "POST", "/api/v1/support/tickets", { token: customer.accessToken, payload: { subject: "Hardening coverage", category, priority: "NORMAL", message: "initial", attachmentIds: [(goodUpload.json() as { id: string }).id] } });
    assert.equal(created.statusCode, 201, created.body);
    const ticket = created.json() as { id: string };
    for (let index = 0; index < 4; index += 1) {
      const reply = await api(app, "POST", `/api/v1/support/tickets/${ticket.id}/messages`, { token: customer.accessToken, payload: { body: `reply ${index}` } });
      assert.equal(reply.statusCode, 201, reply.body);
    }

    const paged = await api(app, "GET", `/api/v1/support/tickets/${ticket.id}?messageLimit=2`, { token: customer.accessToken });
    assert.equal(paged.statusCode, 200, paged.body);
    const pagedBody = paged.json() as { messages: Array<{ body: string }> };
    assert.equal(pagedBody.messages.length, 2, JSON.stringify(pagedBody.messages));
    assert.deepEqual(pagedBody.messages.map((m) => m.body), ["reply 2", "reply 3"]);

    const adminPaged = await api(app, "GET", `/api/v1/admin/support/tickets/${ticket.id}?messageLimit=1`, { token: admin.accessToken });
    assert.equal(adminPaged.statusCode, 200, adminPaged.body);
    assert.equal((adminPaged.json() as { messages: Array<{ body: string }> }).messages.length, 1);

    const full = await api(app, "GET", `/api/v1/support/tickets/${ticket.id}?messageLimit=500`, { token: customer.accessToken });
    assert.equal((full.json() as { messages: Array<{ body: string }> }).messages.length, 5);

    const requesterRead = await api(app, "POST", `/api/v1/support/tickets/${ticket.id}/read`, { token: customer.accessToken });
    assert.equal(requesterRead.statusCode, 201, requesterRead.body);
    const requesterReadAgain = await api(app, "POST", `/api/v1/support/tickets/${ticket.id}/read`, { token: customer.accessToken });
    assert.equal(requesterReadAgain.statusCode, 201, requesterReadAgain.body);
    const afterRequesterRead = await api(app, "GET", `/api/v1/admin/support/tickets/${ticket.id}`, { token: admin.accessToken });
    assert.ok((afterRequesterRead.json() as { readState: { requesterLastReadAt: string | null } }).readState.requesterLastReadAt);
    const staffRead = await api(app, "POST", `/api/v1/admin/support/tickets/${ticket.id}/read`, { token: admin.accessToken });
    assert.equal(staffRead.statusCode, 201, staffRead.body);
    const afterStaffRead = await api(app, "GET", `/api/v1/support/tickets/${ticket.id}`, { token: customer.accessToken });
    assert.ok((afterStaffRead.json() as { readState: { staffLastReadAt: string | null } }).readState.staffLastReadAt);

    const rateUser = await createSession(app, randomPhone());
    const rateTicket = await api(app, "POST", "/api/v1/support/tickets", { token: rateUser.accessToken, payload: { subject: "Rate limit coverage", category, priority: "NORMAL", message: "initial" } });
    assert.equal(rateTicket.statusCode, 201, rateTicket.body);
    const rateTicketId = (rateTicket.json() as { id: string }).id;
    for (let index = 0; index < 30; index += 1) {
      const reply = await api(app, "POST", `/api/v1/support/tickets/${rateTicketId}/messages`, { token: rateUser.accessToken, payload: { body: `bulk ${index}` } });
      assert.equal(reply.statusCode, 201, `reply ${index}: ${reply.body}`);
    }
    const limited = await api(app, "POST", `/api/v1/support/tickets/${rateTicketId}/messages`, { token: rateUser.accessToken, payload: { body: "over limit" } });
    assert.equal(limited.statusCode, 429, limited.body);
    await db.query(`INSERT INTO user_role_assignments (user_id, role) VALUES ($1,'admin') ON CONFLICT DO NOTHING`, [rateUser.user.id]);
    const bypass = await api(app, "POST", `/api/v1/admin/support/tickets/${rateTicketId}/messages`, { token: rateUser.accessToken, payload: { body: "admin bypass" } });
    assert.equal(bypass.statusCode, 429, bypass.body);
    const other = await createSession(app, randomPhone());
    const otherTicket = await api(app, "POST", "/api/v1/support/tickets", { token: other.accessToken, payload: { subject: "Other user", category, priority: "NORMAL", message: "initial" } });
    assert.equal(otherTicket.statusCode, 201, otherTicket.body);
    const otherReply = await api(app, "POST", `/api/v1/support/tickets/${(otherTicket.json() as { id: string }).id}/messages`, { token: other.accessToken, payload: { body: "isolated" } });
    assert.equal(otherReply.statusCode, 201, otherReply.body);

    const currentSla = await api(app, "GET", "/api/v1/admin/support/sla", { token: admin.accessToken });
    assert.equal(currentSla.statusCode, 200, currentSla.body);
    originalSla = currentSla.json() as Record<string, unknown>;
    const deterministicSla = {
      ...originalSla,
      enabled: true,
      timezone: "Africa/Addis_Ababa",
      businessHours: { days: [0,1,2,3,4,5,6], start: "00:00", end: "23:59" },
      firstResponseMinutes: { LOW: 10080, NORMAL: 10080, HIGH: 10080, CRITICAL: 10080 },
      resolutionMinutes: { LOW: 43200, NORMAL: 43200, HIGH: 43200, CRITICAL: 43200 },
      categoryOverrides: {},
      autoEscalateOverdue: false,
      autoEscalateCritical: false,
    };
    const savedSla = await api(app, "PUT", "/api/v1/admin/support/sla", { token: admin.accessToken, payload: deterministicSla });
    assert.equal(savedSla.statusCode, 200, savedSla.body);
    assert.equal((savedSla.json() as { timezone: string }).timezone, "Africa/Addis_Ababa");
    const invalidSla = await api(app, "PUT", "/api/v1/admin/support/sla", { token: admin.accessToken, payload: { ...deterministicSla, timezone: "Invalid/Zone" } });
    assert.equal(invalidSla.statusCode, 400, invalidSla.body);

    const slaUser = await createSession(app, randomPhone());
    const slaTicket = await api(app, "POST", "/api/v1/support/tickets", { token: slaUser.accessToken, payload: { subject: "SLA concurrency", category, priority: "NORMAL", message: "initial" } });
    assert.equal(slaTicket.statusCode, 201, slaTicket.body);
    const slaTicketId = (slaTicket.json() as { id: string }).id;
    await db.query(`UPDATE support_tickets SET first_response_due_at=$2, resolution_due_at=$3, first_response_at=NULL, sla_breached_at=NULL, escalated_at=NULL WHERE id=$1`, [slaTicketId, new Date(Date.now() + 10 * 60 * 1000), new Date(Date.now() + 60 * 60 * 1000)]);
    const slaRuns = await Promise.all([
      api(app, "POST", "/api/v1/admin/support/sla/run", { token: admin.accessToken }),
      api(app, "POST", "/api/v1/admin/support/sla/run", { token: admin.accessToken }),
    ]);
    for (const run of slaRuns) assert.equal(run.statusCode, 201, run.body);
    const warnings = await db.query(`SELECT id FROM support_ticket_events WHERE ticket_id=$1 AND event_type='sla_warning'`, [slaTicketId]);
    assert.equal(warnings.rowCount, 1, `expected one warning, got ${warnings.rowCount}`);
    const followUp = await api(app, "POST", "/api/v1/admin/support/sla/run", { token: admin.accessToken });
    assert.equal(followUp.statusCode, 201, followUp.body);
    const warningsAfter = await db.query(`SELECT id FROM support_ticket_events WHERE ticket_id=$1 AND event_type='sla_warning'`, [slaTicketId]);
    assert.equal(warningsAfter.rowCount, 1, `expected warning dedupe, got ${warningsAfter.rowCount}`);
  } finally {
    if (originalSla && adminAccessToken) {
      await api(app, "PUT", "/api/v1/admin/support/sla", { token: adminAccessToken, payload: originalSla });
    }
    await app.close();
    await db.end();
  }
});
