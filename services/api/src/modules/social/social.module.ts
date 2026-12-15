import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { NotificationsModule } from "../notifications/notifications.module.js";
import { SocialController } from "./social.controller.js";
import { SocialMediaService } from "./social-media.service.js";
import { SocialMediaStorage } from "./social-media-storage.js";
import { SocialService } from "./social.service.js";

@Module({
  imports: [AuthModule, NotificationsModule],
  controllers: [SocialController],
  providers: [SocialService, SocialMediaStorage, SocialMediaService],
  exports: [SocialService, SocialMediaService]
})
export class SocialModule {}
