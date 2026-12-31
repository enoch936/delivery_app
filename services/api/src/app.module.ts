import { Module } from "@nestjs/common";
import { APP_INTERCEPTOR } from "@nestjs/core";
import { DiscoveryCacheInvalidationInterceptor } from "./common/discovery-cache-invalidation.interceptor.js";
import { AppCacheInterceptor } from "./common/cache/app-cache.interceptor.js";
import { CommonModule } from "./common/common.module.js";
import { StorageModule } from "./common/storage/storage.module.js";
import { DatabaseModule } from "./database/database.module.js";
import { RedisModule } from "./redis/redis.module.js";
import { HealthModule } from "./modules/health/health.module.js";
import { PlatformModule } from "./modules/platform/platform.module.js";
import { AuthModule } from "./modules/auth/auth.module.js";
import { DiscoveryModule } from "./modules/discovery/discovery.module.js";
import { CheckoutModule } from "./modules/checkout/checkout.module.js";
import { CartModule } from "./modules/cart/cart.module.js";
import { AddressesModule } from "./modules/addresses/addresses.module.js";
import { UsersModule } from "./modules/users/users.module.js";
import { OrdersModule } from "./modules/orders/orders.module.js";
import { MerchantModule } from "./modules/merchant/merchant.module.js";
import { CourierModule } from "./modules/courier/courier.module.js";
import { AdminModule } from "./modules/admin/admin.module.js";
import { BusinessModule } from "./modules/business/business.module.js";
import { NotificationsModule } from "./modules/notifications/notifications.module.js";
import { ChatModule } from "./modules/chat/chat.module.js";
import { PaymentsModule } from "./modules/payments/payments.module.js";
import { SupportModule } from "./modules/support/support.module.js";
import { TrackingModule } from "./modules/tracking/tracking.module.js";
import { ConfigModule } from "./modules/config/config.module.js";
import { DispatchModule } from "./modules/dispatch/dispatch.module.js";
import { LedgerModule } from "./modules/ledger/ledger.module.js";
import { LoyaltyModule } from "./modules/loyalty/loyalty.module.js";
import { ReportsModule } from "./modules/reports/reports.module.js";
import { PromotionsModule } from "./modules/promotions/promotions.module.js";
import { ReviewsModule } from "./modules/reviews/reviews.module.js";
import { ZonesModule } from "./modules/zones/zones.module.js";
import { GeocodingModule } from "./modules/geocoding/geocoding.module.js";
import { MapsModule } from "./modules/maps/maps.module.js";
import { DevicesModule } from "./modules/devices/devices.module.js";
import { SettlementsModule } from "./modules/settlements/settlements.module.js";
import { PayoutsModule } from "./modules/payouts/payouts.module.js";
import { CodModule } from "./modules/cod/cod.module.js";
import { SubscriptionsModule } from "./modules/subscriptions/subscriptions.module.js";
import { OperatorModule } from "./modules/operator/operator.module.js";
import { ParcelModule } from "./modules/parcel/parcel.module.js";
import { MenuModule } from "./modules/menu/menu.module.js";
import { SocialModule } from "./modules/social/social.module.js";
import { CommunitiesModule } from "./modules/communities/communities.module.js";
import { BookingsModule } from "./modules/bookings/bookings.module.js";
import { IntegrationsModule } from "./modules/integrations/integrations.module.js";
import { AiSuggestionsModule } from "./modules/ai-suggestions/ai-suggestions.module.js";

@Module({
  controllers: [],
  providers: [
    { provide: APP_INTERCEPTOR, useClass: DiscoveryCacheInvalidationInterceptor },
    { provide: APP_INTERCEPTOR, useClass: AppCacheInterceptor }
  ],
  imports: [
    DatabaseModule,
    RedisModule,
    CommonModule,
    StorageModule,
    HealthModule,
    PlatformModule,
    AuthModule,
    DiscoveryModule,
    CheckoutModule,
    CartModule,
    AddressesModule,
    UsersModule,
    OrdersModule,
    MerchantModule,
    CourierModule,
    AdminModule,
    BusinessModule,
    NotificationsModule,
    ChatModule,
    PaymentsModule,
    SupportModule,
    TrackingModule,
    ConfigModule,
    DispatchModule,
    LedgerModule,
    LoyaltyModule,
    ReportsModule,
    PromotionsModule,
    ReviewsModule,
    ZonesModule,
    GeocodingModule,
    MapsModule,
    DevicesModule,
    SettlementsModule,
    PayoutsModule,
    CodModule,
    SubscriptionsModule,
    OperatorModule,
    ParcelModule,
    MenuModule,
    SocialModule,
    CommunitiesModule,
    BookingsModule,
    IntegrationsModule,
    AiSuggestionsModule
  ]
})
export class AppModule {}
