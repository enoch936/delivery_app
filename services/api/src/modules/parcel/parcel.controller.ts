import { Controller, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { RolesGuard } from "../auth/roles.guard.js";
import { SessionGuard } from "../auth/session.guard.js";
import { ParcelService } from "./parcel.service.js";

@ApiTags("parcel")
@ApiBearerAuth()
@UseGuards(SessionGuard, RolesGuard)
@Controller("v1/parcel")
export class ParcelController {
  constructor(private readonly parcel: ParcelService) {}

  // Intentionally no routes exposed yet (scaffold). Add endpoints in Phase 3 with full validation + audits.
}
