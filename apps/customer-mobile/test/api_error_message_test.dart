import 'package:flutter_test/flutter_test.dart';
import 'package:customer_mobile/main.dart';

void main() {
  test('shows the exact invalid field from the API validation envelope', () {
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
      'merchantId must be a UUID',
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
      'challengeId must be longer than or equal to 36 characters, phoneE164 must match /^\\+[1-9]\\d{7,14}\$/ regular expression',
    );
  });

  test('keeps legacy and fallback errors readable', () {
    expect(apiErrorMessage({'message': ['body must be shorter']}, 400), 'body must be shorter');
    expect(apiErrorMessage({'error': {'message': 'Conflict'}}, 409), 'Conflict');
    expect(apiErrorMessage(null, 502), 'Request failed (502)');
  });
}
