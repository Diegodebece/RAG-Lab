import Joi from "joi";

// The rule of a short field a client types: normalized to NFC, trimmed and at most maxLength long. String normalization takes
// quadratic time on a long run of combining marks in the wrong order, so a value far over the limit is refused before it is
// normalized. Only `prepare` runs early enough: Joi's own conversions (normalize, case, trim, replacements) run before every
// rule, and the coerce of an extension runs after the one of its base. An error of `prepare` ends the field at once.
// One composed UTF-16 unit is at most 4 units when decomposed (U+1F82), so a value whose trimmed length is over 4 times the
// limit cannot fit, and would get the same error anyway.
export const normalizedStringRule = (maxLength: number): Joi.StringSchema => {
    const BoundedJoi: Joi.Root = Joi.extend((joi: Joi.Root) => ({
        type: "string",
        base: joi.string(),
        prepare(value: unknown, helpers: Joi.CustomHelpers) {
            if (typeof value === "string" && value.trim().length > 4 * maxLength) {
                return { value, errors: helpers.error("string.max", { limit: maxLength }) };
            }

            return undefined;
        }
    }));

    return BoundedJoi.string().normalize("NFC").trim().max(maxLength);
};
