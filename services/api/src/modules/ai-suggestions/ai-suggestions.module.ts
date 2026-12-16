import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { MerchantModule } from "../merchant/merchant.module.js";
import { RUNTIME_CONFIG, readRuntimeConfig } from "../../config/runtime-config.js";
import { AiSuggestionsController } from "./ai-suggestions.controller.js";
import { AiSuggestionsService } from "./ai-suggestions.service.js";

@Module({
  imports: [AuthModule, MerchantModule],
  controllers: [AiSuggestionsController],
  providers: [AiSuggestionsService, { provide: RUNTIME_CONFIG, useFactory: readRuntimeConfig }],
  exports: [AiSuggestionsService]
})
export class AiSuggestionsModule {}
