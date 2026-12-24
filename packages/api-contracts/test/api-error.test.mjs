import assert from "node:assert/strict";
import test from "node:test";
import { apiErrorMessage } from "../dist/index.js";

test("apiErrorMessage surfaces validation field details from the API envelope", () => {
  assert.equal(
    apiErrorMessage(
      {
        success: false,
        error: { code: "VALIDATION_FAILED", message: "Validation failed", details: ["merchantId must be a UUID"] }
      },
      400
    ),
    "merchantId must be a UUID"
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
    "challengeId must be longer than or equal to 36 characters, phoneE164 must match /^\\+[1-9]\\d{7,14}$/ regular expression"
  );
});

test("apiErrorMessage keeps legacy and fallback messages usable", () => {
  assert.equal(apiErrorMessage({ message: ["body must be shorter"] }, 400), "body must be shorter");
  assert.equal(apiErrorMessage({ error: { message: "Conflict" } }, 409), "Conflict");
  assert.equal(apiErrorMessage(null, 502), "Request failed (502)");
});
