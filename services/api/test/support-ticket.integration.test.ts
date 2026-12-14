import "reflect-metadata";
import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { randomUUID } from "node:crypto";
import { ValidationPipe } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { FastifyAdapter, type NestFastifyApplication } from "@nestjs/platform-fastify";
import pg from "pg";

const databaseUrl = process.env.DATABASE_URL;
let app: NestFastifyApplication;
let db: pg.Client;

async function createSupportOnlyApp(): Promise<NestFastifyApplication> {
  // Minimal app avoids unrelated WIP modules in AppModule (e.g. social) while exercising real support stack.
  const { Module } = await import("@nestjs/common");
  const { DatabaseModule } = await import("../src/database/database.module.js");
  const { CommonModule } = await import("../src/common/common.module.js");
  const { AuthModule } = await import("../src/modules/auth/auth.module.js");
  const { NotificationsModule } = await import("../src/modules/notifications/notifications.module.js");
  const { SupportModule } = await import("../src/modules/support/support.module.js");

  @Module({ imports: [DatabaseModule, CommonModule, AuthModule, NotificationsModule, SupportModule] })
  class SupportTestModule {}

  const instance = await NestFactory.create<NestFastifyApplication>(SupportTestModule, new FastifyAdapter({ logger: false }), { bufferLogs: true });
  instance.setGlobalPrefix("api");
  instance.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }));
  await instance.init();
  await instance.getHttpAdapter().getInstance().ready();
  return instance;
}

async function api(method: string, url: string, opts: { token?: string; payload?: unknown } = {}) {
  return app.inject({ method: method as any, url, headers: { ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}), ...(opts.payload ? { "content-type": "application/json" } : {}) }, payload: opts.payload as any });
}

function randomPhone() { return `+2519${String(Math.floor(Math.random()*1e8)).padStart(8,'0')}`; }

async function createSession(phoneE164: string) {
  const request = await api("POST", "/api/v1/auth/otp/request", { payload: { phoneE164 } });
  assert.equal(request.statusCode, 202, request.body);
  const challengeId = request.json().challengeId as string;
  const verify = await api("POST", "/api/v1/auth/otp/verify", { payload: { phoneE164, challengeId, code: process.env.OTP_DEVELOPMENT_CODE ?? "123456" } });
  assert.equal(verify.statusCode, 201, verify.body);
  return verify.json() as { accessToken: string; user: { id: string; roles: string[] } };
}

async function grantAdmin(userId: string) {
  // schema uses user_roles(user_id, role_name) in this project
  await db.query(`INSERT INTO user_roles (user_id, role_name) VALUES ($1,'admin') ON CONFLICT DO NOTHING`, [userId]);
}

test("support API: create/upload/reply/admin status/reopen/rate (live DB, support-only app)", { skip: !databaseUrl }, async (t) => {
  app = await createSupportOnlyApp();
  db = new pg.Client({ connectionString: databaseUrl, ssl: databaseUrl!.includes("sslmode=require") ? { rejectUnauthorized: false } : undefined });
  await db.connect();
  t.after(async () => { await db.end(); await app.close(); });

  const session = await createSession(randomPhone());

  const categories = await api("GET", "/api/v1/support/categories", { token: session.accessToken });
  assert.equal(categories.statusCode, 200, categories.body);
  const catBody = categories.json() as { items: Array<{ code: string; subcategories: Array<{ code: string }> }>; faqs: unknown[] };
  assert.ok(catBody.items.length > 0);
  assert.ok(Array.isArray(catBody.faqs));

  const upload = await api("POST", "/api/v1/support/attachments", { token: session.accessToken, payload: { fileName: "note.txt", contentType: "text/plain", dataBase64: Buffer.from("hello support", "utf8").toString("base64") } });
  assert.equal(upload.statusCode, 201, upload.body);
  const attachment = upload.json() as { id: string };

  const created = await api("POST", "/api/v1/support/tickets", { token: session.accessToken, payload: { subject: "Need help with delivery", category: catBody.items[0]!.code, subcategory: catBody.items[0]?.subcategories?.[0]?.code ?? undefined, priority: "NORMAL", message: "My delivery is late.", attachmentIds: [attachment.id] } });
  assert.equal(created.statusCode, 201, created.body);
  const ticket = created.json() as { id: string; status: string; ticketNumber?: string };
  assert.equal(ticket.status, "OPEN");
  assert.ok(ticket.id);

  const mine = await api("GET", "/api/v1/support/tickets?limit=10", { token: session.accessToken });
  assert.equal(mine.statusCode, 200, mine.body);
  assert.ok((mine.json() as { items: Array<{ id: string }> }).items.some((x) => x.id === ticket.id));

  const detail = await api("GET", `/api/v1/support/tickets/${ticket.id}`, { token: session.accessToken });
  assert.equal(detail.statusCode, 200, detail.body);
  const detailBody = detail.json() as any;
  const msgs = Array.isArray(detailBody.messages) ? detailBody.messages : [];
  assert.ok(msgs.some((m: any) => Array.isArray(m.attachments) && m.attachments.some((a: any) => a.id === attachment.id)));

  const download = await api("GET", `/api/v1/support/attachments/${attachment.id}`, { token: session.accessToken });
  assert.equal(download.statusCode, 200, download.body);
  assert.equal(download.body, "hello support");

  const reply = await api("POST", `/api/v1/support/tickets/${ticket.id}/messages`, { token: session.accessToken, payload: { body: "Any update please?" } });
  assert.equal(reply.statusCode, 201, reply.body);
  assert.equal(reply.json().sent, true);

  const admin = await createSession(randomPhone());
  await grantAdmin(admin.user.id);
  const resolved = await api("PATCH", `/api/v1/admin/support/tickets/${ticket.id}/status`, { token: admin.accessToken, payload: { status: "RESOLVED", resolutionNote: "Resolved by support." } });
  assert.equal(resolved.statusCode, 200, resolved.body);

  const afterResolve = (await api("GET", `/api/v1/support/tickets/${ticket.id}`, { token: session.accessToken })).json() as any;
  assert.equal(afterResolve.status, "RESOLVED");
  assert.equal(afterResolve.canRate, true);
  assert.equal(afterResolve.canReopen, true);

  const rate = await api("POST", `/api/v1/support/tickets/${ticket.id}/rating`, { token: session.accessToken, payload: { rating: 5, comment: "Great help" } });
  assert.equal(rate.statusCode, 201, rate.body);

  const reopen = await api("POST", `/api/v1/support/tickets/${ticket.id}/reopen`, { token: session.accessToken, payload: { reason: "Issue came back" } });
  assert.equal(reopen.statusCode, 201, reopen.body);
  assert.equal(reopen.json().status, "OPEN");

  const stranger = await createSession(randomPhone());
  const forbidden = await api("GET", `/api/v1/support/tickets/${ticket.id}`, { token: stranger.accessToken });
  assert.equal(forbidden.statusCode, 403, forbidden.body);
});
