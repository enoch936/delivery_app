import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { DiscoveryModule } from "../discovery/discovery.module.js";
import { ReportsModule } from "../reports/reports.module.js";
import { IntegrationsController } from "./integrations.controller.js";
import { IntegrationsService } from "./integrations.service.js";
import { IntegrationApiKeyGuard } from "./integration-api-key.guard.js";

@Module({ imports: [AuthModule, DiscoveryModule, ReportsModule], controllers: [IntegrationsController], providers: [IntegrationsService, IntegrationApiKeyGuard], exports: [IntegrationsService] })
export class IntegrationsModule {}
