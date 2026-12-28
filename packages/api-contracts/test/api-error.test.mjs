import assert from "node:assert/strict";
import test from "node:test";
import { apiErrorMessage } from "../dist/index.js";

test("apiErrorMessage maps raw validation field errors to human-readable messages", () => {
  assert.equal(
    apiErrorMessage(
      {
        success: false,
        error: { code: "VALIDATION_FAILED", message: "Validation failed", details: ["merchantId must be a UUID"] }
      },
      400
    ),
    "This item is unavailable. Please go back and try again."
  );
  assert.equal(
    apiErrorMessage(
      {
        success: false,
        error: {
          code: "VALIDATION_FAILED",
          message: "Validation failed",
          details: ["challengeId must be longer than or equal to 36 characters", "phoneE164 must match /^\\+[1-9]\\d{7,14}$/ regular expression"]
        }
      },
      400
    ),
    "Request a new sign-in code and try again. Enter a valid phone number (e.g. +251911234567)."
  );
  assert.equal(
    apiErrorMessage(
      {
        success: false,
        error: {
          code: "VALIDATION_FAILED",
          message: "Validation failed",
          details: ["code must match /^\\d{6}$/ regular expression"]
        }
      },
      400
    ),
    "Enter the 6-digit verification code."
  );
});

test("apiErrorMessage keeps legacy and fallback messages usable", () => {
  assert.equal(apiErrorMessage({ message: ["body must be shorter"] }, 400), "Please check the information you entered and try again.");
  assert.equal(apiErrorMessage({ error: { message: "Conflict" } }, 409), "Conflict");
  assert.equal(apiErrorMessage(null, 502), "Something went wrong. Please try again.");
});
