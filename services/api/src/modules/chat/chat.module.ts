import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { RedisModule } from "../../redis/redis.module.js";
import { ChatMediaService } from "./chat-media.service.js";
import { ChatController } from "./chat.controller.js";
import { ChatService } from "./chat.service.js";

@Module({
  imports: [AuthModule, RedisModule],
  controllers: [ChatController],
  providers: [ChatService, ChatMediaService],
  exports: [ChatService],
})
export class ChatModule {}
