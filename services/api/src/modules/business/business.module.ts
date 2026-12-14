import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { NotificationsModule } from "../notifications/notifications.module.js";
import { OrdersModule } from "../orders/orders.module.js";
import { DispatchModule } from "../dispatch/dispatch.module.js";
import { BusinessController } from "./business.controller.js";
import { BusinessRelationshipsController } from "./business-relationships.controller.js";
import { BusinessRelationshipsService } from "./business-relationships.service.js";
import { BusinessNetworkController } from "./business-network.controller.js";
import { BusinessNetworkService } from "./business-network.service.js";
import { BusinessProcurementController } from "./business-procurement.controller.js";
import { BusinessProcurementService } from "./business-procurement.service.js";
import { BusinessService } from "./business.service.js";

@Module({
  imports: [AuthModule, NotificationsModule, OrdersModule, DispatchModule],
  controllers: [BusinessController, BusinessRelationshipsController, BusinessNetworkController, BusinessProcurementController],
  providers: [BusinessService, BusinessRelationshipsService, BusinessNetworkService, BusinessProcurementService],
  exports: [BusinessService, BusinessRelationshipsService, BusinessNetworkService, BusinessProcurementService]
})
export class BusinessModule {}
