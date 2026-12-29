part of '../main.dart';

class DiscoverCatalogOption {
  const DiscoverCatalogOption({required this.slug, required this.displayName});

  final String slug;
  final String displayName;
}

class DiscoverCatalogSelector extends StatelessWidget {
  const DiscoverCatalogSelector({
    super.key,
    required this.catalogs,
    required this.selectedCatalog,
    required this.loading,
    required this.error,
    required this.onSelect,
    required this.onRetry,
  });

  final List<DiscoverCatalogOption> catalogs;
  final ValueListenable<String?> selectedCatalog;
  final bool loading;
  final String? error;
  final ValueChanged<String?> onSelect;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    if (loading) {
      return Semantics(
        label: l10n.discoverCatalogLoading,
        liveRegion: true,
        child: SizedBox(
          height: 56,
          child: ListView.separated(
            scrollDirection: Axis.horizontal,
            padding: EdgeInsets.zero,
            itemCount: 3,
            separatorBuilder: (_, _) => SizedBox(width: 8),
            itemBuilder: (_, index) => Padding(
              padding: const EdgeInsets.symmetric(vertical: 4),
              child: SkeletonBox(
                width: 96 + index * 16,
                height: 48,
                borderRadius: 24,
              ),
            ),
          ),
        ),
      );
    }
    if (error != null) {
      return Row(
        children: [
          Expanded(
            child: Text(
              l10n.discoverCatalogError,
              style: Theme.of(context).textTheme.bodyMedium,
            ),
          ),
          TextButton.icon(
            key: const ValueKey('discover-catalog-retry'),
            onPressed: onRetry,
            icon: Icon(Icons.refresh_rounded),
            label: Text(l10n.discoverRetry),
          ),
        ],
      );
    }
    return ValueListenableBuilder<String?>(
      valueListenable: selectedCatalog,
      builder: (context, selected, _) => SizedBox(
        height: 56,
        child: ListView.separated(
          key: const ValueKey('discover-catalog-list'),
          scrollDirection: Axis.horizontal,
          padding: EdgeInsets.zero,
          itemCount: catalogs.length + 1,
          separatorBuilder: (_, _) => SizedBox(width: 8),
          itemBuilder: (context, index) {
            if (index == 0) {
              return _chip(
                key: const ValueKey('discover-catalog-chip-all'),
                context: context,
                slug: null,
                label: l10n.discoverCatalogAll,
                semanticsLabel: l10n.discoverCatalogAll,
                icon: Icons.apps_rounded,
                selected: selected == null,
              );
            }
            final option = catalogs[index - 1];
            return _chip(
              key: ValueKey('discover-catalog-chip-${option.slug}'),
              context: context,
              slug: option.slug,
              label: option.displayName,
              semanticsLabel: l10n.discoverCatalogSemantics(option.displayName),
              icon: discoveryCategoryIcon(option.slug),
              selected: selected == option.slug,
            );
          },
        ),
      ),
    );
  }

  Widget _chip({
    required Key key,
    required BuildContext context,
    required String? slug,
    required String label,
    required String semanticsLabel,
    required IconData icon,
    required bool selected,
  }) {
    return Semantics(
      button: true,
      selected: selected,
      label: semanticsLabel,
      child: ConstrainedBox(
        constraints: const BoxConstraints(minHeight: 48),
        child: ChoiceChip(
          key: key,
          avatar: Icon(icon, size: 18),
          label: Text(label),
          selected: selected,
          showCheckmark: false,
          visualDensity: VisualDensity.standard,
          onSelected: (_) => onSelect(slug),
        ),
      ),
    );
  }
}
