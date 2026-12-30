import { Global, Module } from "@nestjs/common";
import { StorageModule } from "../../common/storage/storage.module.js";
import { AuthModule } from "../auth/auth.module.js";
import { NotificationsModule } from "../notifications/notifications.module.js";
import { SupportController } from "./support.controller.js";
import { SupportService } from "./support.service.js";
import { RUNTIME_CONFIG } from "./support.types.js";
import { readRuntimeConfig } from "../../config/runtime-config.js";

@Global()
@Module({
  imports: [AuthModule, NotificationsModule, StorageModule],
  controllers: [SupportController],
  providers: [SupportService, { provide: RUNTIME_CONFIG, useFactory: readRuntimeConfig }],
  exports: [SupportService]
})
export class SupportModule {}
