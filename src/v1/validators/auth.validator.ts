import Joi from "joi";
import { MAX_EMAIL_LENGTH, MAX_PASSWORD_LENGTH } from "../config/auth.config.js";
import { normalizedStringRule } from "./normalizedString.validator.js";

export interface LoginUserInput {
    email: string;
    password: string;
}

// Normalized to NFC, trimmed and lowercased, so an address is stored and compared one way only:
// "josé" typed as one character or as "e" plus a combining accent is the same account. Joi converts a value before it
// checks any rule, so a huge one is refused by normalizedStringRule before it is normalized or lowercased (only its
// trimmed length is read). Any other is converted first, and its length is checked before the address is parsed.
// One message per email: a value that is too long is also not a valid address, and the client should hear about it
// once. Shared with the schemas that create an account.
export const emailRule = normalizedStringRule(MAX_EMAIL_LENGTH).lowercase().email().required().prefs({ abortEarly: true }).messages({
    "string.base": "Email must be a string",
    "string.empty": "Email cannot be empty",
    "string.email": "Email must be a valid email address",
    "string.max": "Email cannot have more than {#limit} characters",
    "any.required": "Email is required"
});

// No minimum here: login only checks the password, it does not enforce the policy again. Passwords are not
// trimmed: spaces are valid characters.
export const loginUserSchema = Joi.object<LoginUserInput>({
    email: emailRule,
    password: Joi.string().max(MAX_PASSWORD_LENGTH).required().messages({
        "string.base": "Password must be a string",
        "string.empty": "Password cannot be empty",
        "string.max": "Password cannot have more than {#limit} characters",
        "any.required": "Password is required"
    })
});
