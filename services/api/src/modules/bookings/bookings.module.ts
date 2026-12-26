import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { AuditService } from "../../common/audit.service.js";
import { BookingsController } from "./bookings.controller.js";
import { BookingsService } from "./bookings.service.js";

@Module({
  imports: [AuthModule],
  controllers: [BookingsController],
  providers: [BookingsService, AuditService],
  exports: [BookingsService]
})
export class BookingsModule {}
