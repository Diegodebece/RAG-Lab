import { describe, it } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import type { Schema, ValidationResult } from "joi";
import { loginUserSchema } from "../../src/v1/validators/auth.validator.js";
import { createDocumentSchema } from "../../src/v1/validators/documents.validator.js";
import { createProfileSchema } from "../../src/v1/validators/profiles.validator.js";

// The short fields (email, filename, profile name) are refused before they are normalized when their trimmed raw value is
// longer than 4 times the field's limit. The factor is safe only while Unicode keeps to it, which the first test guards.

const hex = (codePoint: number): string => `U+${codePoint.toString(16).toUpperCase().padStart(4, "0")}`;

// validated the way validateBodyMiddleware does it
const validate = (schema: Schema, body: unknown): ValidationResult => schema.validate(body, { abortEarly: false });

// each schema, the limit of its short field and a body with that field
const FIELDS: { name: string; schema: Schema; limit: number; bodyWith: (value: string) => object }[] = [
    { name: "email", schema: loginUserSchema, limit: 254, bodyWith: (email) => ({ email, password: "x" }) },
    { name: "filename", schema: createDocumentSchema, limit: 255, bodyWith: (filename) => ({ filename, text: "An invented text." }) },
    { name: "name", schema: createProfileSchema, limit: 100, bodyWith: (name) => ({ name }) }
];

describe("the factor of 4 between a raw value and its NFC form", () => {
    it("holds for every code point: its NFD form takes at most 4 times its units, and it takes at most 4 times those of its NFC form", () => {
        const problems: string[] = [];

        for (let codePoint = 0; codePoint <= 0x10ffff; codePoint++) {
            if (codePoint >= 0xd800 && codePoint <= 0xdfff) {
                continue;
            }

            const character = String.fromCodePoint(codePoint);

            if (character.normalize("NFD").length > 4 * character.length || character.length > 4 * character.normalize("NFC").length) {
                problems.push(hex(codePoint));
            }
        }

        assert.deepEqual(problems.slice(0, 20), []);
    });
});

describe("a value far over its field's limit is not normalized", () => {
    for (const { name, schema, limit, bodyWith } of FIELDS) {
        it(`never gives normalize more than 4 times the limit of the ${name} (${limit})`, (t: TestContext) => {
            const spy = t.mock.method(String.prototype, "normalize");

            // the spy is on the path of the rule: a short value is seen being normalized
            validate(schema, bodyWith("short"));
            assert.ok(spy.mock.calls.some((call) => String(call.this) === "short"), "the spy does not see what the rule normalizes");
            spy.mock.resetCalls();

            const result = validate(schema, bodyWith("x".repeat(4 * limit + 1)));

            const longest = Math.max(0, ...spy.mock.calls.map((call) => String(call.this).length));
            assert.ok(longest <= 4 * limit, `normalize was given ${longest} units`);
            assert.ok(result.error?.details.some((detail) => detail.path.join(".") === name), "the value is refused");
        });
    }
});

describe("a short field with a lot of space around it", () => {
    // the length that counts against 4 times the limit is the trimmed one (the filename has its own test in documents.test.ts)
    it("is accepted by the email and the profile name rules: spaces around it do not count", () => {
        const spaces = " ".repeat(5000);

        const email = validate(loginUserSchema, { email: `${spaces}ana@example.com${spaces}`, password: "x" });
        const profile = validate(createProfileSchema, { name: `${spaces}Precise${spaces}` });

        assert.equal(email.error, undefined);
        assert.equal(email.value.email, "ana@example.com");
        assert.equal(profile.error, undefined);
        assert.equal(profile.value.name, "Precise");
    });
});

// imported inside each test, so that a missing module fails these and leaves the tests above alone
const loadRule = async () => (await import("../../src/v1/validators/normalizedString.validator.js")).normalizedStringRule;

const typesAndLimits = (result: ValidationResult): [string, unknown][] => (result.error?.details ?? []).map((detail) => [detail.type, detail.context?.limit]);

describe("normalizedStringRule", () => {
    it("refuses a value over 4 times its limit with one string.max error that carries the limit", async () => {
        const rule = (await loadRule())(5);

        assert.deepEqual(typesAndLimits(validate(rule, "x".repeat(21))), [["string.max", 5]]);
    });

    it("otherwise gives the value back in NFC and trimmed, and refuses one longer than its limit", async () => {
        const rule = (await loadRule())(5);
        const decomposed = `e${String.fromCodePoint(0x301)}`.repeat(5);

        const accepted = validate(rule, `  ${decomposed}  `);

        assert.equal(accepted.error, undefined);
        assert.equal(accepted.value, String.fromCodePoint(0xe9).repeat(5));
        assert.deepEqual(typesAndLimits(validate(rule, "x".repeat(6))), [["string.max", 5]]);
    });
});
