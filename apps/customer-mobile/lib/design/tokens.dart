import 'package:flutter/material.dart';

abstract final class AppSpace {
  static const double x1 = 4;
  static const double x2 = 8;
  static const double x3 = 12;
  static const double x4 = 16;
  static const double x6 = 24;
}

abstract final class AppRadius {
  static const double control = 12;
  static const double card = 16;
}

abstract final class AppColors {
  static Color primary(BuildContext context) =>
      Theme.of(context).colorScheme.primary;
  static Color onSurface(BuildContext context) =>
      Theme.of(context).colorScheme.onSurface;
  static Color muted(BuildContext context) =>
      Theme.of(context).colorScheme.onSurfaceVariant;
  static Color surface(BuildContext context) =>
      Theme.of(context).colorScheme.surface;
  static Color surfaceLow(BuildContext context) =>
      Theme.of(context).colorScheme.surfaceContainerLow;
  static Color surfaceHigh(BuildContext context) =>
      Theme.of(context).colorScheme.surfaceContainerHighest;
  static Color border(BuildContext context) =>
      Theme.of(context).colorScheme.outlineVariant;
  static Color error(BuildContext context) =>
      Theme.of(context).colorScheme.error;
  static Color errorSurface(BuildContext context) =>
      Theme.of(context).colorScheme.errorContainer;
  static Color onErrorSurface(BuildContext context) =>
      Theme.of(context).colorScheme.onErrorContainer;
  static Color successSurface(BuildContext context) =>
      Theme.of(context).colorScheme.tertiaryContainer;
  static Color onSuccessSurface(BuildContext context) =>
      Theme.of(context).colorScheme.onTertiaryContainer;
  static Color scrim(BuildContext context, {double opacity = 0.7}) =>
      Theme.of(context).colorScheme.scrim.withValues(alpha: opacity);
}

abstract final class AppTextStyles {
  static TextStyle pageTitle(BuildContext context) =>
      Theme.of(context).textTheme.titleLarge!
          .copyWith(fontWeight: FontWeight.w800);

  static TextStyle sectionTitle(BuildContext context) =>
      Theme.of(context).textTheme.titleMedium!
          .copyWith(fontWeight: FontWeight.w800);

  static TextStyle body(BuildContext context) =>
      Theme.of(context).textTheme.bodyMedium!;

  static TextStyle metadata(BuildContext context) =>
      Theme.of(context).textTheme.bodySmall!
          .copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant);
}
