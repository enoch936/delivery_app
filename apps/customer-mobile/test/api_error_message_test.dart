import 'package:flutter_test/flutter_test.dart';
import 'package:customer_mobile/main.dart';

void main() {
  test('maps validation errors to human-readable messages', () {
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
      'Something went wrong. Please try again.',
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
      'Please check the length of the information you entered. Please enter a valid phone number.',
    );
  });

  test('keeps legacy and fallback errors readable', () {
    expect(apiErrorMessage({'message': ['body must be shorter']}, 400), 'Please check the length of the information you entered.');
    expect(apiErrorMessage({'error': {'message': 'Conflict'}}, 409), 'Conflict');
    expect(apiErrorMessage(null, 502), 'Something went wrong. Please try again.');
  });
}
