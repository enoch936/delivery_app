import 'package:flutter_test/flutter_test.dart';
import 'package:customer_mobile/main.dart';

void main() {
  test('maps raw validation field errors to human-readable messages', () {
    expect(
      apiErrorMessage(
        {
          'success': false,
          'error': {
            'code': 'VALIDATION_FAILED',
            'message': 'Validation failed',
            'details': ['merchantId must be a UUID'],
          },
        },
        400,
      ),
      'This item is unavailable. Please go back and try again.',
    );
    expect(
      apiErrorMessage(
        {
          'success': false,
          'error': {
            'code': 'VALIDATION_FAILED',
            'message': 'Validation failed',
            'details': [
              'challengeId must be longer than or equal to 36 characters',
              'phoneE164 must match /^\\+[1-9]\\d{7,14}\$/ regular expression',
            ],
          },
        },
        400,
      ),
      'Request a new sign-in code and try again. Enter a valid phone number (e.g. +251911234567).',
    );
    expect(
      apiErrorMessage(
        {
          'error': {
            'details': ['code must match /^\\d{6}\$/ regular expression'],
          },
        },
        400,
      ),
      'Enter the 6-digit verification code.',
    );
  });

  test('keeps legacy and fallback errors readable', () {
    expect(apiErrorMessage({'message': ['body must be shorter']}, 400), 'Please check the information you entered and try again.');
    expect(apiErrorMessage({'error': {'message': 'Conflict'}}, 409), 'Conflict');
    expect(apiErrorMessage(null, 502), 'Something went wrong. Please try again.');
  });

  test('normalizes local and spaced Ethiopian phone numbers to E.164', () {
    expect(normalizePhoneE164('0911234567'), '+251911234567');
    expect(normalizePhoneE164('+251 91 123 4567'), '+251911234567');
    expect(normalizePhoneE164('00251911234567'), '+251911234567');
    expect(normalizePhoneE164('12345'), isNull);
  });
}
