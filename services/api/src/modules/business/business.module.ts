import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { NotificationsModule } from "../notifications/notifications.module.js";
import { BusinessController } from "./business.controller.js";
import { BusinessRelationshipsController } from "./business-relationships.controller.js";
import { BusinessRelationshipsService } from "./business-relationships.service.js";
import { BusinessService } from "./business.service.js";

@Module({
  imports: [AuthModule, NotificationsModule],
  controllers: [BusinessController, BusinessRelationshipsController],
  providers: [BusinessService, BusinessRelationshipsService],
  exports: [BusinessService, BusinessRelationshipsService]
})
export class BusinessModule {}
