import { BadRequestException, ForbiddenException, Injectable } from "@nestjs/common";
import { AuditService } from "../../common/audit.service.js";
import { hasMerchantPermission } from "../merchant/merchant.permissions.js";
import { MerchantService } from "../merchant/merchant.service.js";
import { DatabaseService } from "../../database/database.service.js";
import type { RuntimeConfig } from "../../config/runtime-config.js";
import { RUNTIME_CONFIG } from "../../config/runtime-config.js";
import { Inject } from "@nestjs/common";

type ProductDraft = {
  title: string;
  description: string;
  bullets: string[];
  provider: "local-rules" | "configured";
  model: string | null;
  fallbackUsed: boolean;
};

type SupportDraft = {
  subject: string;
  body: string;
  nextSteps: string[];
  internalNote: string;
  provider: "local-rules" | "configured";
  model: string | null;
  fallbackUsed: boolean;
};

type ProductInput = {
  displayName: string;
  category?: string | null;
  features?: readonly string[];
  tone: string;
  language: string;
};

type SupportInput = {
  tone: string;
  language: string;
};

type TicketContext = {
  id: string;
  subject: string;
  description: string | null;
  category: string;
  priority: string;
  status: string;
  messages: readonly string[];
};

@Injectable()
export class AiSuggestionsService {
  constructor(
    private readonly database: DatabaseService,
    private readonly merchant: MerchantService,
    private readonly audit: AuditService,
    @Inject(RUNTIME_CONFIG) private readonly config: RuntimeConfig
  ) {}

  async draftProduct(userId: string, input: ProductInput, requestId: string | null): Promise<ProductDraft> {
    const membership = await this.merchant.membership(userId);
    if (!hasMerchantPermission(membership.role, membership.permissions, "catalog:manage")) {
      throw new ForbiddenException("Catalog permission is required for AI product drafts.");
    }
    const name = this.clean(input.displayName, 120);
    if (!name) throw new BadRequestException("A product name is required.");
    const category = this.clean(input.category ?? "", 80);
    const features = (input.features ?? []).map((feature) => this.clean(feature, 160)).filter(Boolean).slice(0, 10);
    const system = "You write concise, truthful Ethiopian marketplace product copy. Never invent prices, certifications, health claims, availability, or delivery promises. Return JSON only with title, description, and bullets (3-5 items).";
    const user = JSON.stringify({ name, category, features, tone: input.tone, language: input.language });
    const generated = await this.generate(system, user);
    const candidate = this.validateProductDraft(generated) ?? this.fallbackProduct(name, category, features, input.tone, input.language);
    await this.audit.record({
      actorUserId: userId,
      action: "ai.product_description_draft_generated",
      entityType: "merchant",
      entityId: membership.merchantId,
      requestId,
      metadata: { provider: candidate.provider, fallbackUsed: candidate.fallbackUsed, tone: input.tone, language: input.language }
    });
    return candidate;
  }

  async draftSupportReply(userId: string, ticketId: string, input: SupportInput, requestId: string | null): Promise<SupportDraft> {
    const ticket = await this.lookupTicket(ticketId);
    const system = "You draft empathetic support replies. Use only the supplied ticket facts. Never invent refunds, delivery outcomes, timelines, or commitments. Return JSON only with subject, body, nextSteps (2-4 items), and internalNote.";
    const user = JSON.stringify({
      ticketNumber: ticket.id,
      subject: ticket.subject,
      description: ticket.description,
      category: ticket.category,
      priority: ticket.priority,
      status: ticket.status,
      recentMessages: ticket.messages,
      tone: input.tone,
      language: input.language
    });
    const generated = await this.generate(system, user);
    const candidate = this.validateSupportDraft(generated) ?? this.fallbackSupport(ticket, input.tone, input.language);
    await this.audit.record({
      actorUserId: userId,
      action: "ai.support_reply_draft_generated",
      entityType: "support_ticket",
      entityId: ticket.id,
      requestId,
      metadata: { provider: candidate.provider, fallbackUsed: candidate.fallbackUsed, tone: input.tone, language: input.language }
    });
    return candidate;
  }

  status() {
    return { provider: this.config.aiProvider, model: this.config.aiProvider === "configured" ? this.config.aiModel : null, reviewOnly: true };
  }

  private async generate(system: string, user: string): Promise<unknown | null> {
    if (this.config.aiProvider !== "configured" || !this.config.aiBaseUrl || !this.config.aiApiKey) return null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.aiTimeoutMs ?? 15_000);
    try {
      const response = await fetch(`${this.config.aiBaseUrl}/v1/chat/completions`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${this.config.aiApiKey}`
        },
        body: JSON.stringify({
          model: this.config.aiModel ?? "gpt-5-mini",
          temperature: 0.2,
          max_tokens: 700,
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: system },
            { role: "user", content: this.clean(user, 12_000) }
          ]
        }),
        signal: controller.signal
      });
      if (!response.ok) return null;
      const payload = await response.json() as { choices?: Array<{ message?: { content?: unknown } }> };
      const content = payload.choices?.[0]?.message?.content;
      if (typeof content !== "string") return null;
      return JSON.parse(content) as unknown;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  private async lookupTicket(ticketId: string): Promise<TicketContext> {
    const result = await this.database.query<{
      id: string; subject: string; description: string | null; category: string; priority: string; status: string;
    }>(
      `SELECT id, subject, description, category, priority, status FROM support_tickets WHERE id = $1`,
      [ticketId]
    );
    const row = result.rows[0];
    if (!row) throw new BadRequestException("Ticket not found.");
    const messages = await this.database.query<{ body: string }>(
      `SELECT body FROM support_messages WHERE ticket_id = $1 AND is_internal = false ORDER BY created_at DESC LIMIT 3`,
      [ticketId]
    );
    return {
      id: row.id,
      subject: this.clean(row.subject, 160),
      description: this.clean(row.description ?? "", 2000),
      category: this.clean(row.category, 40),
      priority: this.clean(row.priority, 20),
      status: this.clean(row.status, 30),
      messages: messages.rows.map((message) => this.clean(message.body, 1000)).filter(Boolean)
    };
  }

  private fallbackProduct(name: string, category: string, features: readonly string[], tone: string, language: string): ProductDraft {
    const lead = language === "am" ? "ይህ" : "Meet";
    const categoryText = category ? (language === "am" ? ` በ${category}` : ` for ${category.toLowerCase()}`) : "";
    const highlights = features.length > 0 ? features : [language === "am" ? "ጥራት" : "quality", language === "am" ? "አስተማማኝነት" : "reliability", language === "am" ? "ጥሩ ዋጋ" : "value"];
    const toneText = tone === "premium" ? (language === "am" ? "ልዩ ጥራት" : "a refined choice") : tone === "concise" ? (language === "am" ? "ቀላል መግለጫ" : "a clear choice") : (language === "am" ? "ምቹ ምርጫ" : "a practical choice");
    return {
      title: `${name}${categoryText ? ` — ${category}` : ""}`,
      description: `${lead} ${name}${categoryText}, ${toneText}. ${language === "am" ? "መረጃውን ይገምግመው፤ ከፈለጉ ዝርዝሮችን ያስተካክሉ።" : "Review the details below and edit them before publishing."}`,
      bullets: highlights.slice(0, 5).map((feature) => `${feature}`),
      provider: "local-rules",
      model: null,
      fallbackUsed: true
    };
  }

  private fallbackSupport(ticket: TicketContext, tone: string, language: string): SupportDraft {
    const warm = tone === "warm";
    const greeting = language === "am" ? "ሰላም፣" : warm ? "Hello," : "Hi,";
    const summary = ticket.description || ticket.subject;
    const statusLine = language === "am" ? `ሁኔታ፡ ${ticket.status}.` : `Current status: ${ticket.status.replaceAll("_", " ").toLowerCase()}.`;
    return {
      subject: `Re: ${ticket.subject}`,
      body: `${greeting}\n\n${language === "am" ? "ስለ ጉዳዩ እናመሰግናለን።" : "Thank you for reaching out about"} ${summary}. ${statusLine}\n\n${language === "am" ? "ተጨማሪ መረጃ ካለዎት እባክዎ ያጋሩ።" : "If you have any additional details, please share them so we can continue reviewing."}`,
      nextSteps: [
        language === "am" ? "ተጨማሪ መረጃ ከፈለጉ ይጠይቁ።" : "Confirm any missing order or delivery details.",
        language === "am" ? "መፍትሄውን ከመላክ በፊት ማጽደቅ።" : "Review and approve the final response before sending."
      ],
      internalNote: `${language === "am" ? "አውቶማቲክ ረቂቅ" : "Automated draft"}; priority=${ticket.priority}; category=${ticket.category}.`,
      provider: "local-rules",
      model: null,
      fallbackUsed: true
    };
  }

  private validateProductDraft(value: unknown): ProductDraft | null {
    if (!this.isRecord(value)) return null;
    const title = this.clean(value.title, 180);
    const description = this.clean(value.description, 2000);
    const bullets = Array.isArray(value.bullets) ? value.bullets.map((item) => this.clean(item, 240)).filter(Boolean).slice(0, 5) : [];
    if (!title || !description || bullets.length < 3) return null;
    return { title, description, bullets, provider: "configured", model: this.config.aiModel ?? "gpt-5-mini", fallbackUsed: false };
  }

  private validateSupportDraft(value: unknown): SupportDraft | null {
    if (!this.isRecord(value)) return null;
    const subject = this.clean(value.subject, 180);
    const body = this.clean(value.body, 4000);
    const nextSteps = Array.isArray(value.nextSteps) ? value.nextSteps.map((item) => this.clean(item, 240)).filter(Boolean).slice(0, 4) : [];
    const internalNote = this.clean(value.internalNote, 1000);
    if (!subject || !body || nextSteps.length < 2 || !internalNote) return null;
    return { subject, body, nextSteps, internalNote, provider: "configured", model: this.config.aiModel ?? "gpt-5-mini", fallbackUsed: false };
  }

  private clean(value: unknown, max: number): string {
    if (typeof value !== "string") return "";
    return value
      .replace(/[\u0000-\u001f\u007f]/g, " ")
      .replace(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g, "[email]")
      .replace(/\+?\d[\d\s()-]{7,}\d/g, "[phone]")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, max);
  }

  private isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
  }
}
