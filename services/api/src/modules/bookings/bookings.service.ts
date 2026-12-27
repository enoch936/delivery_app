import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { assertBookingTransition, isBookingBusinessKind, type BookingStatus } from "@delivery-app/domain";
import { DatabaseService } from "../../database/database.service.js";
import { AuditService } from "../../common/audit.service.js";

@Injectable()
export class BookingsService {
  constructor(private readonly database: DatabaseService, private readonly audit: AuditService) {}

  async create(userId: string, input: { merchantId: string; checkInDate: string; checkOutDate?: string; guestCount: number; roomType?: string; specialRequests?: string }, requestId: string | null) {
    const merchant = await this.database.query<{ id: string; business_kind: string | null; display_name: string }>(
      "SELECT id, business_kind, display_name FROM merchants WHERE id=$1 AND status='active'",
      [input.merchantId]
    );
    const row = merchant.rows[0];
    if (!row) throw new NotFoundException("Business not found.");
    if (!isBookingBusinessKind(String(row.business_kind ?? ""))) throw new BadRequestException("This business does not accept bookings.");
    const checkIn = new Date(`${input.checkInDate}T00:00:00Z`);
    const checkOut = input.checkOutDate ? new Date(`${input.checkOutDate}T00:00:00Z`) : null;
    if (Number.isNaN(checkIn.getTime())) throw new BadRequestException("Check-in date is invalid.");
    if (checkOut && (Number.isNaN(checkOut.getTime()) || checkOut <= checkIn)) throw new BadRequestException("Check-out date must be after check-in.");
    const created = await this.database.query<{ id: string; status: string; created_at: Date }>(
      `INSERT INTO business_bookings (user_id, merchant_id, status, check_in_date, check_out_date, guest_count, room_type, special_requests)
       VALUES ($1,$2,'requested',$3::date,$4::date,$5,$6,$7) RETURNING id,status,created_at`,
      [userId, input.merchantId, input.checkInDate, input.checkOutDate ?? null, input.guestCount, input.roomType?.trim() || null, input.specialRequests?.trim() || null]
    );
    const booking = created.rows[0]!;
    await this.audit.record({ actorUserId: userId, action: "booking.created", entityType: "business_booking", entityId: booking.id, requestId, metadata: { merchantId: input.merchantId } });
    return { id: booking.id, status: booking.status, merchantId: input.merchantId, merchantName: row.display_name, checkInDate: input.checkInDate, checkOutDate: input.checkOutDate ?? null, guestCount: input.guestCount, roomType: input.roomType?.trim() || null, createdAt: booking.created_at.toISOString() };
  }

  async listMine(userId: string, limit: number, offset: number) {
    const result = await this.database.query<any>(
      `SELECT b.id,b.status,b.check_in_date,b.check_out_date,b.guest_count,b.room_type,b.special_requests,b.created_at,m.id as merchant_id,m.display_name,m.logo_url,m.business_kind
       FROM business_bookings b JOIN merchants m ON m.id=b.merchant_id WHERE b.user_id=$1 ORDER BY b.created_at DESC LIMIT $2 OFFSET $3`,
      [userId, limit, offset]
    );
    return { items: result.rows.map((r) => ({ id: r.id, status: r.status, checkInDate: r.check_in_date, checkOutDate: r.check_out_date, guestCount: r.guest_count, roomType: r.room_type, specialRequests: r.special_requests, createdAt: r.created_at.toISOString(), merchant: { id: r.merchant_id, displayName: r.display_name, logoUrl: r.logo_url, businessKind: r.business_kind } })) };
  }

  async listForMerchant(userId: string, merchantId: string, limit: number, offset: number) {
    const allowed = await this.database.query("SELECT 1 FROM merchant_memberships WHERE merchant_id=$1 AND user_id=$2 AND role IN ('owner','manager','staff')", [merchantId, userId]);
    if (!allowed.rows[0]) throw new ForbiddenException("You do not have access to this business.");
    const result = await this.database.query<any>(
      `SELECT b.id,b.status,b.check_in_date,b.check_out_date,b.guest_count,b.room_type,b.special_requests,b.created_at,u.display_name as customer_name,u.phone_e164
       FROM business_bookings b JOIN users u ON u.id=b.user_id WHERE b.merchant_id=$1 ORDER BY b.created_at DESC LIMIT $2 OFFSET $3`,
      [merchantId, limit, offset]
    );
    return { items: result.rows.map((r) => ({ id: r.id, status: r.status, checkInDate: r.check_in_date, checkOutDate: r.check_out_date, guestCount: r.guest_count, roomType: r.room_type, specialRequests: r.special_requests, createdAt: r.created_at.toISOString(), customerName: r.customer_name, customerPhone: r.phone_e164 })) };
  }

  async cancel(userId: string, bookingId: string, requestId: string | null) {
    const current = await this.database.query<{ id: string; status: string }>(
      "SELECT id, status FROM business_bookings WHERE id=$1 AND user_id=$2",
      [bookingId, userId]
    );
    const row = current.rows[0];
    if (!row) throw new NotFoundException("Booking not found.");
    try {
      assertBookingTransition(row.status as BookingStatus, "cancelled");
    } catch {
      throw new ConflictException("Booking cannot be cancelled in its current state.");
    }
    await this.database.query("UPDATE business_bookings SET status='cancelled', updated_at=now() WHERE id=$1", [bookingId]);
    await this.audit.record({ actorUserId: userId, action: "booking.cancelled", entityType: "business_booking", entityId: bookingId, requestId });
    return { id: bookingId, status: "cancelled" };
  }

  async confirm(userId: string, bookingId: string, requestId: string | null) {
    const row = await this.database.query<{ merchant_id: string; status: string }>("SELECT merchant_id, status FROM business_bookings WHERE id=$1", [bookingId]);
    const booking = row.rows[0];
    if (!booking?.merchant_id) throw new NotFoundException("Booking not found.");
    const allowed = await this.database.query("SELECT 1 FROM merchant_memberships WHERE merchant_id=$1 AND user_id=$2 AND role IN ('owner','manager','staff')", [booking.merchant_id, userId]);
    if (!allowed.rows[0]) throw new ForbiddenException("You do not have access to this business.");
    try {
      assertBookingTransition(booking.status as BookingStatus, "confirmed");
    } catch {
      throw new ConflictException("Booking cannot be confirmed in its current state.");
    }
    const result = await this.database.query<{ id: string }>("UPDATE business_bookings SET status='confirmed', updated_at=now() WHERE id=$1 RETURNING id", [bookingId]);
    if (!result.rows[0]) throw new NotFoundException("Booking not found.");
    await this.audit.record({ actorUserId: userId, action: "booking.confirmed", entityType: "business_booking", entityId: bookingId, requestId, metadata: { merchantId: booking.merchant_id } });
    return { id: bookingId, status: "confirmed" };
  }

  async listForAdmin(limit: number, offset: number) {
    const result = await this.database.query<any>(
      `SELECT b.id,b.status,b.check_in_date,b.check_out_date,b.guest_count,b.room_type,b.special_requests,b.created_at,
              u.display_name as customer_name,u.phone_e164,m.id as merchant_id,m.display_name as merchant_name,m.business_kind
       FROM business_bookings b
       JOIN users u ON u.id=b.user_id
       JOIN merchants m ON m.id=b.merchant_id
       ORDER BY b.created_at DESC LIMIT $1 OFFSET $2`,
      [limit, offset]
    );
    return { items: result.rows.map((r) => ({ id: r.id, status: r.status, checkInDate: r.check_in_date, checkOutDate: r.check_out_date, guestCount: r.guest_count, roomType: r.room_type, specialRequests: r.special_requests, createdAt: r.created_at.toISOString(), customerName: r.customer_name, customerPhone: r.phone_e164, merchant: { id: r.merchant_id, displayName: r.merchant_name, businessKind: r.business_kind } })) };
  }
}
