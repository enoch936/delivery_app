import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { MerchantModule } from "../merchant/merchant.module.js";
import { MenuController, MerchantMenuQrController } from "./menu.controller.js";
import { MenuService } from "./menu.service.js";

@Module({
  imports: [AuthModule, MerchantModule],
  controllers: [MenuController, MerchantMenuQrController],
  providers: [MenuService],
  exports: [MenuService]
})
export class MenuModule {}
