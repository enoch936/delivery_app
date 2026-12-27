import 'package:flutter/material.dart';

import '../main.dart';
import 'account_ui.dart';

/// The customer's rating summary plus the reviews they have written.
class ReviewsScreen extends StatefulWidget {
  const ReviewsScreen({super.key, required this.client});

  final ApiClient client;

  @override
  State<ReviewsScreen> createState() => _ReviewsScreenState();
}

class _ReviewsScreenState extends State<ReviewsScreen> {
  bool loading = true;
  String? error;
  double ratingAverage = 0;
  int ratingCount = 0;
  List<Map<String, dynamic>> reviews = [];

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() => error = null);
    try {
      final results = await Future.wait([
        widget.client.get('/v1/users/me'),
        widget.client.get('/v1/reviews/me'),
      ]);
      final profile = asMap(results[0]);
      final list = asList(asMap(results[1])['items']);
      if (!mounted) return;
      setState(() {
        ratingAverage = (profile['ratingAverage'] as num?)?.toDouble() ?? 0;
        ratingCount = (profile['ratingCount'] as num?)?.toInt() ?? 0;
        reviews = list;
      });
    } catch (cause) {
      if (mounted) setState(() => error = cause.toString());
    } finally {
      if (mounted) setState(() => loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Reviews & ratings')),
      body: Builder(
        builder: (context) {
          if (loading) return AccountLoadingWithRetry(onRetry: _load, message: 'Loading your reviews…');
          if (error != null && reviews.isEmpty) {
            return ListView(
              padding: const EdgeInsets.fromLTRB(20, 24, 20, 32),
              children: [ErrorBanner(message: error!, onRetry: _load)],
            );
          }
          return RefreshIndicator(
            onRefresh: _load,
            child: ListView(
              padding: const EdgeInsets.fromLTRB(20, 12, 20, 32),
              children: [
                _RatingSummary(average: ratingAverage, count: ratingCount),
                if (error != null) ...[
                  const SizedBox(height: 16),
                  ErrorBanner(message: error!, onRetry: _load),
                ],
                const SizedBox(height: 24),
                const Padding(
                  padding: EdgeInsets.only(left: 4, bottom: 8),
                  child: Text(
                    'REVIEWS YOU WROTE',
                    style: TextStyle(
                      color: accountMuted,
                      fontSize: 11,
                      fontWeight: FontWeight.w700,
                      letterSpacing: 0.4,
                    ),
                  ),
                ),
                if (reviews.isEmpty)
                  const AccountEmpty(
                    icon: Icons.star_outline_rounded,
                    title: 'No reviews yet',
                    message: 'After a delivery you can rate the merchant, the courier and your delivery experience.',
                  )
                else
                  ...reviews.map((review) => _ReviewCard(review: review)),
              ],
            ),
          );
        },
      ),
    );
  }
}

class _RatingSummary extends StatelessWidget {
  const _RatingSummary({required this.average, required this.count});

  final double average;
  final int count;

  @override
  Widget build(BuildContext context) {
    final hasRating = count > 0;
    return Container(
      padding: const EdgeInsets.all(20),
      decoration: BoxDecoration(
        color: accountSurface,
        borderRadius: BorderRadius.circular(20),
        border: Border.all(color: accountBorder),
      ),
      child: Row(
        children: [
          Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                hasRating ? average.toStringAsFixed(1) : '—',
                style: const TextStyle(
                  fontSize: 40,
                  fontWeight: FontWeight.w800,
                  height: 1,
                  color: accountInk,
                ),
              ),
              const SizedBox(height: 6),
              _Stars(rating: average),
            ],
          ),
          const SizedBox(width: 20),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Text(
                  'Your rating from others',
                  style: TextStyle(fontWeight: FontWeight.w700, fontSize: 14),
                ),
                const SizedBox(height: 4),
                Text(
                  hasRating
                      ? 'Based on $count ${count == 1 ? 'review' : 'reviews'} from merchants and couriers after completed orders.'
                      : 'Merchants and couriers can rate you after a completed delivery.',
                  style: const TextStyle(
                    color: accountMuted,
                    fontSize: 12,
                    height: 1.4,
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _ReviewCard extends StatelessWidget {
  const _ReviewCard({required this.review});

  final Map<String, dynamic> review;

  @override
  Widget build(BuildContext context) {
    final rating = (review['rating'] as num?)?.toInt() ?? 0;
    final subjectType = review['subjectType']?.toString() ?? 'delivery';
    final subjectName = review['subjectName']?.toString();
    final comment = review['comment']?.toString();
    return Container(
      margin: const EdgeInsets.only(bottom: 12),
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: accountSurface,
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: accountBorder),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              AccountAvatar(
                name: subjectName ?? subjectType,
                url: review['subjectAvatarUrl']?.toString(),
                size: 36,
              ),
              const SizedBox(width: 10),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      subjectName?.trim().isNotEmpty == true
                          ? subjectName!
                          : 'Your ${subjectType == 'courier'
                                ? 'courier'
                                : subjectType == 'merchant'
                                ? 'merchant'
                                : 'delivery'}',
                      style: const TextStyle(
                        fontWeight: FontWeight.w700,
                        fontSize: 14,
                      ),
                    ),
                    const SizedBox(height: 2),
                    Text(
                      '${_label(subjectType)} · ${shortDate(review['createdAt']?.toString())}',
                      style: const TextStyle(color: accountMuted, fontSize: 11),
                    ),
                  ],
                ),
              ),
              _Stars(rating: rating.toDouble()),
            ],
          ),
          if (comment != null && comment.trim().isNotEmpty) ...[
            const SizedBox(height: 12),
            Text(
              comment.trim(),
              style: const TextStyle(fontSize: 13, height: 1.45),
            ),
          ],
          const SizedBox(height: 10),
          Text(
            'Order ${review['orderNumber'] ?? ''}',
            style: const TextStyle(
              color: accountMuted,
              fontSize: 11,
              fontWeight: FontWeight.w600,
            ),
          ),
        ],
      ),
    );
  }

  String _label(String subjectType) {
    if (subjectType == 'courier') return 'Courier';
    if (subjectType == 'merchant') return 'Merchant';
    return 'Delivery';
  }
}

class _Stars extends StatelessWidget {
  const _Stars({required this.rating});

  final double rating;

  @override
  Widget build(BuildContext context) {
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: List.generate(5, (index) {
        final filled = rating >= index + 1;
        final half = !filled && rating >= index + 0.5;
        return Icon(
          filled
              ? Icons.star_rounded
              : half
              ? Icons.star_half_rounded
              : Icons.star_border_rounded,
          size: 15,
          color: const Color(0xFFE0A15A),
        );
      }),
    );
  }
}
