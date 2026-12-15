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
