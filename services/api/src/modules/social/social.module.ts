import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { NotificationsModule } from "../notifications/notifications.module.js";
import { CommunitiesModule } from "../communities/communities.module.js";
import { PublicSocialController, SocialController } from "./social.controller.js";
import { SocialEvents } from "./social.events.js";
import { SocialMediaService } from "./social-media.service.js";
import { SocialMediaStorage } from "./social-media-storage.js";
import { SocialService } from "./social.service.js";

@Module({
  imports: [AuthModule, NotificationsModule, CommunitiesModule],
  controllers: [SocialController, PublicSocialController],
  providers: [SocialService, SocialMediaStorage, SocialMediaService, SocialEvents],
  exports: [SocialService, SocialMediaService, SocialEvents]
})
export class SocialModule {}
