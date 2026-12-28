import { Module } from "@nestjs/common";
import { RedisModule } from "../../redis/redis.module.js";
import { AuthModule } from "../auth/auth.module.js";
import { NotificationsModule } from "../notifications/notifications.module.js";
import { OrdersModule } from "../orders/orders.module.js";
import { PromotionsModule } from "../promotions/promotions.module.js";
import { SocialModule } from "../social/social.module.js";
import { SupportModule } from "../support/support.module.js";
import { MerchantController, MerchantProfileImagesController, ProductImagesController } from "./merchant.controller.js";
import { MerchantService } from "./merchant.service.js";

@Module({
  imports: [AuthModule, RedisModule, NotificationsModule, OrdersModule, PromotionsModule, SocialModule, SupportModule],
  controllers: [MerchantController, ProductImagesController, MerchantProfileImagesController],
  providers: [MerchantService],
  exports: [MerchantService]
})
export class MerchantModule {}
