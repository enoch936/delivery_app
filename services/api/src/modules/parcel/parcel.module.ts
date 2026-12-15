import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { MapsModule } from "../maps/maps.module.js";
import { NotificationsModule } from "../notifications/notifications.module.js";
import { SocialModule } from "../social/social.module.js";
import { ParcelController } from "./parcel.controller.js";
import { ParcelService } from "./parcel.service.js";

@Module({
  imports: [AuthModule, MapsModule, NotificationsModule, SocialModule],
  controllers: [ParcelController],
  providers: [ParcelService]
})
export class ParcelModule {}
