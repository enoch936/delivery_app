import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';

class AppLocalizations {
  const AppLocalizations(this.locale);

  final Locale locale;

  static const supportedLocales = [Locale('en'), Locale('am')];

  static const localizationsDelegates = <LocalizationsDelegate<dynamic>>[
    AppLocalizations.delegate,
    GlobalMaterialLocalizations.delegate,
    GlobalWidgetsLocalizations.delegate,
    GlobalCupertinoLocalizations.delegate,
  ];

  static AppLocalizations of(BuildContext context) =>
      Localizations.of<AppLocalizations>(context, AppLocalizations) ?? const AppLocalizations(Locale('en'));

  bool get _amharic => locale.languageCode == 'am';

  String _t(String english, String amharic) => _amharic ? amharic : english;

  String get discover => _t('Discover', 'ፈልግ');
  String get orders => _t('Orders', 'ትዕዛዞች');
  String get profile => _t('Profile', 'መገለጫ');
  String get cart => _t('Cart', 'ጋሪ');
  String get signOut => _t('Sign out', 'ውጣ');
  String get helpAndSupport => _t('Help and support', 'እገዛ እና ድጋፍ');
  String get helpSubtitle => _t('In-app support is available from order details.', 'የውስጠ-መተግበሪያ ድጋፍ ከትዕዛዝ ዝርዝር ይገኛል።');
  String get yourCart => _t('Your cart', 'የእርስዎ ጋሪ');
  String get language => _t('Language', 'ቋንቋ');
  String get english => _t('English', 'እንግሊዝኛ');
  String get amharic => _t('Amharic', 'አማርኛ');
  String get connectedTo => _t('Connected to', 'ተገናኝቷል');
  String get signInTitle => _t('Good food,\nright now.', 'ጣፋጭ ምግብ፣\nአሁኑኑ።');
  String get signInSubtitle => _t(
        'Sign in with the phone number you use for deliveries. We will send a one-time code.',
        'በማድረጊያ የሚጠቀሙበትን የስልክ ቁጥር ያስገቡ። የአንድ ጊዜ ኮድ እንልካለን።',
      );
  String enterCodeTo(String phone) => _t('Enter the code sent to $phone.', 'ወደ $phone የተላከውን ኮድ ያስገቡ።');
  String get courierSignInTitle => _t('Ready to\nhit the road?', 'ለመንገድ\nተዘጋጅተዋል?');
  String get courierSignInSubtitle => _t('Sign in with your courier phone number. We will text you a one-time code.', 'በማድረሻ የስልክ ቁጥርዎ ይግቡ። የአንድ ጊዜ ኮድ በፅሁፍ እንልካለን።');
  String get courierAccessNote => _t('Courier access is reviewed by operations. You must be approved and online to receive offers.', 'የማድረሻ መዳረሻ በኦፕሬሽን ይገመገማል። ቅናሾችን ለመቀበል መፀደቅ እና በመስመር ላይ መሆን ያስፈልጋል።');
  String get phoneNumber => _t('Phone number', 'የስልክ ቁጥር');
  String get oneTimeCode => _t('One-time code', 'የአንድ ጊዜ ኮድ');
  String get sendSignInCode => _t('Send sign-in code', 'የመግቢያ ኮድ ላክ');
  String get connecting => _t('Connecting…', 'በመገናኘት ላይ…');
  String get sending => _t('Sending…', 'በመላክ ላይ…');
  String get verifying => _t('Verifying…', 'በማረጋገጥ ላይ…');
  String get continueLabel => _t('Continue', 'ቀጥል');
  String get differentNumber => _t('Use a different number', 'ሌላ ቁጥር ተጠቀም');
  String get resendCode => _t('Resend code', 'ኮዱን እንደገና ላክ');
  String get welcomeShoppingEyebrow => _t('SHOP + DISCOVER', 'ይግዙ + ያግኙ');
  String get welcomeShoppingTitle => _t('Your city,\nat your door.', 'ከተማዎ፣\nበበርዎ ላይ።');
  String get welcomeShoppingBody => _t(
        'Browse food, shops and everyday finds from local merchants, then have it brought to you in one simple flow.',
        'ምግብ፣ ሱቆች እና የዕለት ተዕለት እቃዎችን ከአካባቢ ነጋዴዎች ይፈልጉ፤ ሁሉንም በአንድ ቀላል ሂደት ይቀበሉ።',
      );
  String get welcomeParcelEyebrow => _t('PARCELS + DRIVERS', 'ጥቅሎች + አሽከርካሪዎች');
  String get welcomeParcelTitle => _t('Move what\nmatters.', 'የሚያስፈልገውን\nያንቀሳቅሱ።');
  String get welcomeParcelBody => _t(
        'Send a parcel across town, follow the driver live, and know what is happening at every handoff.',
        'ጥቅል በከተማው ውስጥ ይላኩ፣ አሽከርካሪውን በቀጥታ ይከታተሉ እና በእያንዳንዱ ርክክብ ላይ የሚሆነውን ይወቁ።',
      );
  String get welcomeSocialEyebrow => _t('FEED + COMMUNITY', 'ምግብ + ማህበረሰብ');
  String get welcomeSocialTitle => _t('Find your\npeople here.', 'የራስዎን ሰዎች\nእዚህ ያግኙ።');
  String get welcomeSocialBody => _t(
        'See what people are loving, share a post, follow communities and keep the city feeling close.',
        'ሰዎች የሚወዱትን ይመልከቱ፣ ልጥፍ ያጋሩ፣ ማህበረሰቦችን ይከተሉ እና ከተማዎን ቅርብ ያድርጉ።',
      );
  String get welcomeSecurityEyebrow => _t('SECURE + QUICK', 'ደህንነት + ፍጥነት');
  String get welcomeSecurityTitle => _t('Fast when you\nneed it.', 'ሲያስፈልግዎ\nፈጣን።');
  String get welcomeSecurityBody => _t(
        'Clear prices, protected sign-in, live order updates and support that stays with you from tap to doorstep.',
        'ግልጽ ዋጋዎች፣ የተጠበቀ መግቢያ፣ የቀጥታ ትዕዛዝ ዝመና እና ከመንካት እስከ በርዎ የሚከተልዎ ድጋፍ።',
      );
  String get welcomeContinue => _t('Continue to sign in', 'ወደ መግቢያ ቀጥል');
  String get next => _t('Next', 'ቀጣይ');
  String get skip => _t('Skip', 'ዝለል');
  String get notificationPreferences => _t('Notification preferences', 'የማሳወቂያ ምርጫዎች');
  String get orderUpdates => _t('Order updates', 'የትዕዛዝ ዝመናዎች');
  String get promotions => _t('Promotions', 'ማስታወቂያዎች');
  String get pushNotifications => _t('Push notifications', 'የpush ማሳወቂያዎች');
  String get smsNotifications => _t('SMS notifications', 'የSMS ማሳወቂያዎች');
  String get emailNotifications => _t('Email notifications', 'የኢሜይል ማሳወቂያዎች');
  String get terms => _t(
        'By continuing you agree to the delivery_app terms and privacy policy.',
        'በመቀጠል የdelivery_app ውሎችን እና የግላዊነት መመሪያን ተቀብለዋል።',
      );
  String get savedOffline => _t('Saved offline. It will sync automatically.', 'በኦፍላይን ተቀምጧል። በራስ-ሰር ይመሳሰላል።');
  String get offlineMode => _t('Offline: showing saved data', 'ኦፍላይን፦ የተቀመጠ ውሂብ በማሳየት ላይ');
  String get pendingSync => _t('Pending sync', 'በመመሳሰል ላይ');
  String get today => _t('Today', 'ዛሬ');
  String get earnings => _t('Earnings', 'ገቢ');
  String get refresh => _t('Refresh', 'አድስ');
  String get cashSelected => _t('Cash payment selected. Pay the courier on delivery.', 'የጥሬ ገንዘብ ክፍያ ተመርጧል። በማድረሻ ጊዜ ለማድረሻው ይክፈሉ።');
  String get sandboxPaymentCompleted => _t('Sandbox payment completed.', 'የሙከራ ክፍያ ተጠናቅቋል።');
  String get liveLocationSent => _t('Live location sent.', 'ቀጥታ አካባቢ ተልኳል።');
  String get locationServiceRequired => _t('Turn on location services to receive deliveries.', 'ማድረሻዎችን ለመቀበል የአካባቢ አገልግሎትን ያብሩ።');
  String get locationPermissionRequired => _t('Location permission is required while you are online.', 'በመስመር ላይ ሳለ የአካባቢ ፈቃድ ያስፈልጋል።');
  String get discoverCatalogAll => _t('All', 'ሁሉም');
  String get discoverCatalogs => _t('Catalogs', 'ካታሎጎች');
  String get discoverCatalogLoading => _t('Loading catalogs…', 'ካታሎጎችን በመጫን ላይ…');
  String get discoverCatalogError => _t('Could not load catalogs.', 'ካታሎጎችን መጫን አልተቻለም።');
  String get discoverResultsError => _t('Could not load results.', 'ውጤቶችን መጫን አልተቻለም።');
  String get discoverNoCatalogResults => _t('No merchants in this catalog.', 'በዚህ ካታሎግ ውስጥ ነጋዴዎች የሉም።');
  String get discoverNoResults => _t('No accounts found', 'ምንም መለያ አልተገኘም');
  String get discoverNoResultsHint => _t('Try a different name or handle.', 'ሌላ ስም ወይም ቅጽል ስም ይሞክሩ።');
  String get discoverClearFilter => _t('Clear filter', 'ማጣሪያን አጽዳ');
  String get discoverRetry => _t('Retry', 'እንደገና ሞክር');
  String get discoverPeople => _t('People', 'ሰዎች');
  String get discoverMerchants => _t('Merchants', 'ነጋዴዎች');
  String get discoverOrganizations => _t('Organizations', 'ድርጅቶች');
  String discoverCatalogSemantics(String name) => _t('Catalog: $name', 'ካታሎግ፦ $name');

  // Full-screen map and location picker strings
  String get mapPinDeliveryTitle => _t('Pin delivery location', 'የማድረሻ ቦታን ምልክት ያድርጉ');
  String get mapPinPickupTitle => _t('Pin pickup point', 'የመውሰጃ ቦታን ምልክት ያድርጉ');
  String get mapPinDropoffTitle => _t('Pin drop-off point', 'የማስረከቢያ ቦታን ምልክት ያድርጉ');
  String get mapOrderTrackingTitle => _t('Live order map', 'የቀጥታ ትዕዛዝ ካርታ');
  String get mapViewPlaceTitle => _t('Location map', 'የቦታ ካርታ');
  String get mapSearchHint => _t('Search building, street or landmark', 'ሕንፃ፣ መንገድ ወይም ምልክት ይፈልጉ');
  String get mapSearchClear => _t('Clear search', 'ፍለጋን አጽዳ');
  String get mapSearchSemantics => _t('Search places', 'ቦታዎችን ፈልግ');
  String get mapBackSemantics => _t('Back', 'ተመለስ');
  String get mapMyLocationSemantics => _t('Use my current location', 'የአሁኑን ቦታዬን ተጠቀም');
  String get mapCompassSemantics => _t('Reset map north', 'ካርታውን ወደ ሰሜን መልስ');
  String get mapLayersSemantics => _t('Map layers', 'የካርታ ገፅታዎች');
  String get mapFitRouteSemantics => _t('Fit route on screen', 'መንገዱን በስክሪን አሳይ');
  String get mapExpandSemantics => _t('Open full screen map', 'ሙሉ ስክሪን ካርታ ክፈት');
  String get mapLayerTitle => _t('Map style', 'የካርታ ቅርጽ');
  String get mapLayerAuto => _t('Auto (match app theme)', 'ራስ-ሰር (ከመተግበሪያው ጋር)');
  String get mapLayerStandard => _t('Light map', 'ብሩህ ካርታ');
  String get mapLayerDark => _t('Dark map', 'ጨለማ ካርታ');
  String get mapMoveHint => _t('Drag or tap the map to place the pin exactly.', 'ምልክቱን በትክክል ለማስቀመጥ ካርታውን ያንቀሳቅሱ ወይም ይንኩ።');
  String get mapFindingAddress => _t('Finding address…', 'አድራሻ በመፈለግ ላይ…');
  String get mapNoLocationYet => _t('Move the map to pick a location', 'ቦታ ለመምረጥ ካርታውን ያንቀሳቅሱ');
  String get mapConfirmLocation => _t('Confirm location', 'ቦታውን አረጋግጥ');
  String get mapConfirmPickup => _t('Confirm pickup point', 'የመውሰጃ ቦታን አረጋግጥ');
  String get mapConfirmDropoff => _t('Confirm drop-off point', 'የማስረከቢያ ቦታን አረጋግጥ');
  String get mapCheckingZone => _t('Checking delivery area…', 'የማድረሻ ክልልን በማረጋገጥ ላይ…');
  String get mapInServiceArea => _t('Inside delivery area', 'በማድረሻ ክልል ውስጥ ነው');
  String mapInServiceZoneNamed(String zone) => _t('Delivering in $zone', 'በ$zone ውስጥ እናደርሳለን');
  String get mapOutsideServiceArea => _t('Outside our delivery area. Move the pin inside a covered area to continue.', 'ከማድረሻ ክልላችን ውጭ ነው። ለመቀጠል ምልክቱን በምንሸፍነው ክልል ውስጥ ያድርጉ።');
  String get mapZoneCheckError => _t('Could not check delivery area. Check your connection and retry.', 'የማድረሻ ክልሉን ማረጋገጥ አልተቻለም። ግንኙነትዎን ያረጋግጡ እና እንደገና ይሞክሩ።');
  String get mapSavedSection => _t('Saved & recent places', 'የተቀመጡ እና የቅርብ ጊዜ ቦታዎች');
  String get mapNoSearchResults => _t('No places found. Try another spelling or move the pin.', 'ምንም ቦታ አልተገኘም። ሌላ አጻጻፍ ይሞክሩ ወይም ምልክቱን ያንቀሳቅሱ።');
  String get mapSearchProviderOff => _t('Place search is turned off. Saved places and map pin still work.', 'የቦታ ፍለጋ ጠፍቷል። የተቀመጡ ቦታዎች እና የካርታ ምልክት አሁንም ይሰራሉ።');
  String get mapReverseProviderOff => _t('Address lookup is turned off. You can still confirm these coordinates.', 'የአድራሻ ፍለጋ ጠፍቷል። እነዚህን መጋጠሚያዎች አሁንም ማረጋገጥ ይችላሉ።');
  String get mapReverseErrorKeepLast => _t('Could not refresh address. Showing last known result.', 'አድራሻውን ማደስ አልተቻለም። የመጨረሻው የታወቀ አድራሻ እየታየ ነው።');
  String get mapOfflineSearch => _t('No internet connection. Showing saved and recent places.', 'የኢንተርኔት ግንኙነት የለም። የተቀመጡ እና የቅርብ ጊዜ ቦታዎች እየታዩ ነው።');
  String get mapStyleLoadFailed => _t('Could not load the map. Check your connection and try again.', 'ካርታውን መጫን አልተቻለም። ግንኙነትዎን ያረጋግጡ እና እንደገና ይሞክሩ።');
  String get mapNearbyLandmark => _t('Near', 'አቅራቢያ');
  String get mapRetry => _t('Retry', 'እንደገና ሞክር');
  String get mapClearRecent => _t('Clear recent', 'የቅርብ ጊዜ አጽዳ');
  String get mapPermissionTitle => _t('Share your location?', 'አካባቢዎን ያጋሩ?');
  String get mapPermissionBody => _t(
        'We use your GPS once to center the map on where you are so pinning your delivery spot is faster and more accurate.',
        'የማድረሻ ቦታዎን በፍጥነት እና በትክክል ምልክት እንዲያደርጉ ካርታውን በእርስዎ አካባቢ ለማዕከል GPSዎን እንጠቀማለን።',
      );
  String get mapPermissionAllow => _t('Allow location', 'አካባቢ ፍቀድ');
  String get mapPermissionNotNow => _t('Not now', 'አሁን አይደለም');
  String get mapPermissionDenied => _t('Location permission was denied. Move the map manually or allow it in settings.', 'የአካባቢ ፈቃድ ተከልክሏል። ካርታውን በእጅ ያንቀሳቅሱ ወይም በቅንብሮች ውስጥ ይፍቀዱ።');
  String get mapPermissionPermanent => _t('Location permission is blocked. Open app settings to turn it on.', 'የአካባቢ ፈቃድ ታግዷል። ለማብራት የመተግበሪያ ቅንብሮችን ይክፈቱ።');
  String get mapGpsOff => _t('Location services (GPS) are turned off. Turn on GPS or move the map manually.', 'የአካባቢ አገልግሎት (GPS) ጠፍቷል። GPSን ያብሩ ወይም ካርታውን በእጅ ያንቀሳቅሱ።');
  String get mapLocationFailed => _t('Could not get your current location. Please try again.', 'የአሁኑን ቦታዎን ማግኘት አልተቻለም። እባክዎ እንደገና ይሞክሩ።');
  String get mapOpenSettings => _t('Open settings', 'ቅንብሮችን ክፈት');
  String get mapPickOnMap => _t('Pick on full-screen map', 'በሙሉ ስክሪን ካርታ ላይ ምረጥ');
  String get mapTypeSaved => _t('Saved', 'የተቀመጠ');
  String get mapTypeRecent => _t('Recent', 'የቅርብ ጊዜ');
  String get mapTypeMerchant => _t('Business', 'ንግድ');
  String get mapTypeBuilding => _t('Building', 'ሕንፃ');
  String get mapTypeAccessPoint => _t('Landmark', 'ምልክት');
  String get mapWaitingCourier => _t('Waiting for courier location', 'የማድረሻው አካባቢ እየተጠበቀ ነው');
  String get mapCourierLegend => _t('Courier', 'ማድረሻ');
  String get mapStoreLegend => _t('Store', 'ሱቅ');
  String get mapYouLegend => _t('You', 'እርስዎ');
  String get mapPinSemantics => _t('Selected map location pin', 'የተመረጠው የካርታ ቦታ ምልክት');
  String mapAccuracyLabel(int meters) => _t('Accuracy ±$meters m', 'ትክክለኛነት ±$meters ሜ');

  // Parcel & driver request strings
  String get parcelTitle => _t('Parcel & driver', 'ጥቅል እና አሽከርካሪ');
  String get parcelModePackage => _t('Send a package', 'ጥቅል ላክ');
  String get parcelModeDriver => _t('Request a driver', 'አሽከርካሪ ጥራ');
  String get parcelModePackageSubtitle => _t(
        'A courier delivers your item safely with a recipient code.',
        'ማድረሻ እቃዎን በተቀባይ ኮድ በደህና ያደርሳል።',
      );
  String get parcelModeDriverSubtitle => _t(
        'A nearby driver comes to you — no package details or code required.',
        'በአቅራቢያ ያለ አሽከርካሪ ወደ እርስዎ ይመጣል — የእቃ ዝርዝር ወይም ኮድ አያስፈልግም።',
      );
  String get parcelFrom => _t('From', 'ከ');
  String get parcelTo => _t('To', 'ወደ');
  String get parcelTapToPin => _t('Tap to choose on map', 'በካርታ ላይ ለመምረጥ ይንኩ');
  String get parcelSwapLocations => _t('Swap pickup and drop-off', 'መነሻና መድረሻን ቀያይር');
  String get parcelCurrentLocation => _t('Current location', 'አሁን ያለሁበት');
  String get parcelUseForPickup => _t('Setting pickup', 'መነሻ እየተመረጠ ነው');
  String get parcelUseForDropoff => _t('Setting drop-off', 'መድረሻ እየተመረጠ ነው');
  String get parcelRecipientTitle => _t('Recipient', 'ተቀባይ');
  String get parcelRecipientName => _t('Recipient name', 'የተቀባይ ስም');
  String get parcelRecipientPhone => _t('Recipient phone', 'የተቀባይ ስልክ');
  String get parcelRecipientPhoneWhy => _t(
        'Required so the recipient receives the 6-digit delivery code. Local numbers like 09… or 07… work too.',
        'ተቀባዩ የ6 አሃዝ መቀበያ ኮድ እንዲያገኝ ያስፈልጋል። እንደ 09… ወይም 07… ያሉ ቁጥሮች ይሰራሉ።',
      );
  String get parcelOptionalContactTitle => _t('Optional details', 'አማራጭ ዝርዝሮች');
  String get parcelOptionalPhone => _t('Contact phone (optional)', 'የመገናኛ ስልክ (አማራጭ)');
  String get parcelOptionalPhoneHint => _t(
        'Leave blank for no delivery code. You can type 09…, 07…, or +251…',
        'ኮድ ካላስፈለገ ባዶ ይተዉት። 09…፣ 07… ወይም +251… መጻፍ ይችላሉ።',
      );
  String get parcelServiceType => _t('Delivery type', 'የአገልግሎት ዓይነት');
  String get parcelSizeTitle => _t('Package size', 'የጥቅል መጠን');
  String get parcelWhatSending => _t('What are you sending?', 'ምን እየላኩ ነው?');
  String get parcelWhatSendingHint => _t('Example: Documents, shoes, small gift box', 'ምሳሌ፦ ሰነዶች፣ ጫማ፣ ትንሽ ሳጥን');
  String get parcelNoteTitle => _t('Note for driver', 'ለአሽከርካሪው ማስታወሻ');
  String get parcelNoteHint => _t('Gate, landmark, or helpful instructions (optional)', 'በር፣ ምልክት ወይም ጠቃሚ መመሪያ (አማራጭ)');
  String get parcelAddPhoto => _t('Add photo', 'ፎቶ ጨምር');
  String get parcelUploadingPhoto => _t('Uploading…', 'በመጫን ላይ…');
  String get parcelPriceTitle => _t('Estimated fee', 'ግምታዊ ክፍያ');
  String get parcelPaymentTitle => _t('Payment method', 'የክፍያ ዘዴ');
  String get parcelNoPaymentMethods => _t(
        'Payments are temporarily unavailable. You can still review and save your request, then pay when ready.',
        'ክፍያዎች ለጊዜው አይገኙም። ጥያቄዎን አስቀምጠው ሲዘጋጁ መክፈል ይችላሉ።',
      );
  String get parcelReviewButton => _t('Review request', 'ጥያቄውን ገምግም');
  String get parcelRequestPackageButton => _t('Request courier', 'ማድረሻ ጥራ');
  String get parcelRequestDriverButton => _t('Request driver', 'አሽከርካሪ ጥራ');
  String get parcelReviewTitle => _t('Review your request', 'ጥያቄዎን ያረጋግጡ');
  String get parcelRecentTab => _t('Recent', 'የቅርብ ጊዜ');
  String get parcelNewTab => _t('New', 'አዲስ');
  String get parcelNoRecentTitle => _t('No requests yet', 'እስካሁን ምንም ጥያቄ የለም');
  String get parcelNoRecentBody => _t(
        'Your package deliveries and driver trips will appear here.',
        'የላኩዋቸው ጥቅሎች እና የአሽከርካሪ ጉዞዎች እዚህ ይታያሉ።',
      );
  String get parcelSuccessPackageTitle => _t('Request sent', 'ጥያቄው ተልኳል');
  String get parcelSuccessDriverTitle => _t('Driver requested', 'አሽከርካሪ ተጠይቋል');
  String get parcelSuccessNoCode => _t(
        'No handoff code is needed. Your driver can complete the trip on arrival.',
        'ምንም መቀበያ ኮድ አያስፈልግም። አሽከርካሪው ሲደርስ ጉዞውን ያጠናቅቃል።',
      );
  String get parcelSuccessWithCode => _t(
        'Share this 6-digit code with the recipient when the courier arrives.',
        'ማድረሻው ሲደርስ ይህን የ6 አሃዝ ኮድ ለተቀባዩ ያጋሩ።',
      );
  String get parcelTrackLive => _t('Track live', 'በቀጥታ ተከታተል');
  String get parcelSignInNeeded => _t('Sign in on the Profile tab to send a package or request a driver.', 'ጥቅል ለመላክ ወይም አሽከርካሪ ለመጥራት በመገለጫ ትር ይግቡ።');
  String get parcelInvalidPhone => _t('Enter a valid phone number like 0911234567 or +251911234567.', 'ትክክለኛ ስልክ ቁጥር ያስገቡ (ለምሳሌ 0911234567 ወይም +251911234567)።');
  String get parcelNeedBothPoints => _t('Choose both pickup and drop-off points to continue.', 'ለመቀጠል መነሻ እና መድረሻ ቦታዎችን ይምረጡ።');
  String get parcelNeedRecipient => _t('Add the recipient name and phone number so we can send the delivery code.', 'የመቀበያ ኮድ ለመላክ የተቀባዩን ስም እና ስልክ ቁጥር ያስገቡ።');
  String get parcelNeedDescription => _t('Add a short description of what you are sending.', 'ስለሚልኩት እቃ አጭር መግለጫ ያስገቡ።');
  String get parcelWaitEstimate => _t('Please wait for the fee estimate, then try again.', 'እባክዎ ግምታዊ ክፍያው እስኪመጣ ይጠብቁ እና እንደገና ይሞክሩ።');
  String get parcelOfflineError => _t('No internet connection right now. Check your signal and try again.', 'አሁን የኢንተርኔት ግንኙነት የለም። ግንኙነትዎን ያረጋግጡ እና እንደገና ይሞክሩ።');
  String get parcelTimeoutError => _t('That took too long to respond. Please try again in a moment.', 'ምላሹ በጣም ዘግይቷል። እባክዎ ከጥቂት ጊዜ በኋላ እንደገና ይሞክሩ።');
  String get parcelPaymentFailedError => _t('We could not complete your payment. No courier was dispatched — please try again.', 'ክፍያውን ማጠናቀቅ አልተቻለም። ማድረሻ አልተላከም — እባክዎ እንደገና ይሞክሩ።');
  String get parcelGenericError => _t('Could not send your request right now. Please try again.', 'ጥያቄዎን አሁን መላክ አልተቻለም። እባክዎ እንደገና ይሞክሩ።');
  String get parcelRateLimitedError => _t('Too many attempts. Please wait a moment and try again.', 'በጣም ብዙ ሙከራዎች። እባክዎ ትንሽ ይጠብቁ እና እንደገና ይሞክሩ።');
  String get parcelSessionExpiredError => _t('Your session expired. Please sign in again to continue.', 'ክፍለ ጊዜዎ አብቅቷል። ለመቀጠል እንደገና ይግቡ።');
  String get parcelEstimateRoad => _t('Road route', 'በመንገድ ርቀት');
  String get parcelEstimateApprox => _t('Estimate', 'ግምት');
  String get parcelNoCodeBadge => _t('No code needed', 'ኮድ አያስፈልግም');
  String get parcelCodeBadge => _t('6-digit code', 'የ6 አሃዝ ኮድ');

  // Communities
  String get communityTitle => _t('Communities', 'ማህበረሰቦች');
  String get communityFindYourPeople => _t('Find your people', 'የራስዎን ሰዎች ያግኙ');
  String get communityFindSubtitle => _t(
        'Join public circles or request access to private communities.',
        'ይፋዊ ክበቦችን ይቀላቀሉ ወይም የግል ማህበረሰቦችን መዳረሻ ይጠይቁ።',
      );
  String get communityCreate => _t('Create', 'ፍጠር');
  String get communityJoined => _t('Joined', 'የተቀላቀሉ');
  String get communitySuggested => _t('Suggested', 'የተጠቆሙ');
  String get communitySearchHint => _t('Search communities', 'ማህበረሰቦችን ፈልግ');
  String get communitySearchSemantics => _t('Search communities', 'ማህበረሰቦችን ፈልግ');
  String get communityCreateAction => _t('Create a community', 'ማህበረሰት ፍጠር');
  String get communityLoadMore => _t('Load more', 'ተጨማሪ ጫን');
  String get communityLoading => _t('Loading communities…', 'ማህበረሰቦችን በመጫን ላይ…');
  String get communityCatalogLoading => _t('Loading catalogs…', 'ካታሎጎችን በመጫን ላይ…');
  String get communityCatalogError => _t('Could not load catalogs.', 'ካታሎጎችን መጫን አልተቻለም።');
  String communityCatalogSemantics(String name) => _t('Catalog: $name', 'ካታሎግ፦ $name');
  String get communityRetry => _t('Retry', 'እንደገና ሞክር');
  String get communityClearFilter => _t('Clear filter', 'ማጣሪያን አጽዳ');
  String get communityEmpty => _t('No communities found', 'ምንም ማህበረሰት አልተገኘም');
  String get communityEmptyHint => _t(
        'Try another search, pick a different catalog, or create a community.',
        'ሌላ ፍለጋ ይሞክሩ፣ ሌላ ካታሎግ ይምረጡ፣ ወይም ማህበረሰት ይፍጠሩ።',
      );
  String get communityError => _t('Could not load communities.', 'ማህበረሰቦችን መጫን አልተቻለም።');
  String get communityPosts => _t('Posts', 'ልጥፎች');
  String get communityChat => _t('Chat', 'ውይይት');
  String communityMembersCount(int count) => _t('$count members', '$count አባላት');
  String get communityMembers => _t('Members', 'አባላት');
  String get communityAbout => _t('About', 'ስለ እና');
  String get communityJoin => _t('Join', 'ቀላቀል');
  String get communityRequestJoin => _t('Request to join', 'መቀላቀል ጠይቅ');
  String get communityRequestPending => _t('Request pending', 'ጥያቄ በመጠባበቅ ላይ ነው');
  String get communityLeave => _t('Leave', 'ልቀቅ');
  String get communityManage => _t('Manage', 'አስተዳድር');
  String get communityOpen => _t('Open', 'ክፈት');
  String get communityGroup => _t('Group', 'ቡድን');
  String get communityChannel => _t('Channel', 'ቻናል');
  String get communityReport => _t('Report', 'ሪፖርት አድርግ');
  String get communityBlock => _t('Block', 'አግድ');
  String get communityMute => _t('Mute', 'ድምጽ አጥፋ');
  String get communityUnmute => _t('Unmute', 'ድምጽ አብራ');
  String get communityInvite => _t('Invite', 'ጋብዝ');
  String get communityRules => _t('Rules', 'ደንቦች');
  String get communityCatalog => _t('Catalog', 'ካታሎግ');
  String get communityName => _t('Community name', 'የማህበረሰት ስም');
  String get communityDescription => _t('Description', 'መግለጫ');
  String get communityVisibilityPublic => _t('Public', 'ይፋዊ');
  String get communityVisibilityPrivate => _t('Private', 'የግል');
  String get communityJoinApproval => _t('Join requires approval', 'መቀላቀል ፈቃድ ይፈልጋል');
  String get communitySlug => _t('URL name', 'የURL ስም');
  String get communityAvatar => _t('Avatar', 'አባሪ ምስል');
  String get communityCover => _t('Cover', 'ሽፋን ምስል');
  String get communityCreateTitle => _t('Create a community', 'ማህበረሰት ፍጠር');
  String get communityEditTitle => _t('Edit community', 'ማህበረሰትን አርትዕ');
  String get communityTyping => _t('typing…', 'እየጻፈ ነው…');
  String get communityReadOnly => _t('Only owners and admins can edit this community.', 'ባለቤቶችና አስተዳዳሪዎች ብቻ ይህን ማህበረሰት ማርትዕ ይችላሉ።');
  String get communityAnnouncement => _t('Announcement', 'ማስታወቂያ');
  String get communityRoleOwner => _t('Owner', 'ባለቤት');
  String get communityRoleAdmin => _t('Admin', 'አስተዳዳሪ');
  String get communityRoleModerator => _t('Moderator', 'ሞደሬተር');
  String get communityRoleMember => _t('Member', 'አባል');
  String communityCardSemantics(String name) => _t('Community: $name', 'ማህበረሰት፦ $name');
  String communityJoinSemantics(String name) => _t('Join $name', '$nameን ቀላቀል');
  String communityRequestSemantics(String name) => _t('Request to join $name', '$nameን መቀላቀል ጠይቅ');
  String get communityTypeLabel => _t('Community type', 'የማህበረሰት አይነት');
  String get communityTypeGroupHint => _t('Everyone in the group can post.', 'በቡድኑ ውስጥ ሁሉም ሰው ልጥፍ ማጋራት ይችላል።');
  String get communityTypeChannelHint => _t('Only admins can post to a channel.', 'በቻናል ላይ አስተዳዳሪዎች ብቻ ልጥፍ ማጋራት ይችላሉ።');
  String get communityVisibilityLabel => _t('Visibility', 'ታይነት');
  String get communityRulesHint => _t('Optional guidelines for members', 'ለአባላት አማራጭ መመሪያዎች');
  String get communityDescriptionHint => _t('What brings people together?', 'ሰዎችን የሚያገናኝ ምንድን ነው?');
  String get communitySlugAutoHint => _t('Leave blank to generate automatically.', 'በራስ-ሰር ለመፍጠር ባዶ ይተዉት።');
  String get communitySlugRegenerate => _t('Regenerate', 'እንደገና ፍጠር');
  String get communitySlugAvailable => _t('Available', 'ይገኛል');
  String get communitySlugTaken => _t('Taken', 'ተወስዷል');
  String get communitySlugChecking => _t('Checking…', 'በማረጋገጥ ላይ…');
  String get communityNameRequired => _t('Enter a community name.', 'የማህበረሰት ስም ያስገቡ።');
  String get communityDescriptionRequired => _t('Enter a description (1–1200 characters).', 'መግለጫ ያስገቡ (1–1200 ፊደላት)።');
  String get communitySlugInvalid => _t('Use lowercase letters, numbers, and hyphens.', 'ትንሽ ፊደላት፣ ቁጥሮች እና ሰረገላዎች ብቻ ይጠቀሙ።');
  String get communitySave => _t('Save changes', 'ለውጦችን አስቀምጥ');
  String get communityCancel => _t('Cancel', 'ሰርዝ');
  String get communityCreatedMessage => _t('Community created.', 'ማህበረሰት ተፈጠረ።');
  String get communityUpdatedMessage => _t('Community updated.', 'ማህበረሰት ተዘመነ።');
  String get communityUploading => _t('Uploading image…', 'ምስል በመጫን ላይ…');
  String get communityUploadImage => _t('Upload image', 'ምስል ጫን');
  String get communityRemoveImage => _t('Remove image', 'ምስል አስወግድ');
  String get communityImageUrlHint => _t('Or paste an image URL', 'ወይም የምስል አድራሻ ይለጥፉ');
  String get communityImageTooLarge => _t('Choose an image smaller than 8 MB.', 'ከ8 MB በታች የሆነ ምስል ይምረጡ።');
  String get communityImageTypeError => _t('Choose a JPEG, PNG, or WebP image.', 'JPEG፣ PNG ወይም WebP ምስል ይምረጡ።');
  String get communityUploadFailed => _t('Could not upload the image. Try again.', 'ምስሉን መጫን አልተቻለም። እንደገና ይሞክሩ።');
  String get communitySignInForInvite => _t('Sign in to open this community invite.', 'የዚህን ማህበረሰት ግብዣ ለመክፈት ይግቡ።');
  String get communityInviteInvalid => _t('This community invite is not valid.', 'ይህ የማህበረሰት ግብዣ ትክክል አይደለም።');
  String get communityInviteFailed => _t('Could not open the community invite.', 'የማህበረሰት ግብዣውን መክፈት አልተቻለም።');
  String get communityRequests => _t('Requests', 'ጥያቄዎች');

  static const LocalizationsDelegate<AppLocalizations> delegate = _AppLocalizationsDelegate();
}

class _AppLocalizationsDelegate extends LocalizationsDelegate<AppLocalizations> {
  const _AppLocalizationsDelegate();

  @override
  bool isSupported(Locale locale) => ['en', 'am'].contains(locale.languageCode);

  @override
  Future<AppLocalizations> load(Locale locale) => SynchronousFuture(AppLocalizations(locale));

  @override
  bool shouldReload(covariant LocalizationsDelegate<AppLocalizations> old) => false;
}
