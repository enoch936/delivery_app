import { Module } from "@nestjs/common";
import { DatabaseModule } from "../../database/database.module.js";
import { AuthModule } from "../auth/auth.module.js";
import { UsersAvatarController, UsersController } from "./users.controller.js";
import { UsersService } from "./users.service.js";

@Module({
  imports: [AuthModule, DatabaseModule],
  controllers: [UsersController, UsersAvatarController],
  providers: [UsersService],
  exports: [UsersService]
})
export class UsersModule {}
