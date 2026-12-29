import assert from "node:assert/strict";
import test from "node:test";
import { validate } from "class-validator";
import { plainToInstance } from "class-transformer";
import { PageQuery } from "../src/modules/social/social.controller.js";

test("social PageQuery rejects limit above server cap", async () => {
  const query = plainToInstance(PageQuery, { limit: "100", offset: "0" });
  const errors = await validate(query);
  assert.ok(errors.some((error) => error.property === "limit"));
});
