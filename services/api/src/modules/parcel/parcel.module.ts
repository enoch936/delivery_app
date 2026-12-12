import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { ParcelController } from "./parcel.controller.js";
import { ParcelService } from "./parcel.service.js";

@Module({
  imports: [AuthModule],
  controllers: [ParcelController],
  providers: [ParcelService]
})
export class ParcelModule {}
