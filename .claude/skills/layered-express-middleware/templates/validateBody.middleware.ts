import type { Request, Response, NextFunction } from "express";
import type { ObjectSchema, ValidationErrorItem } from "joi";
import { AppError } from "../utils/appError.util.js";
import { cutEchoedKey } from "../utils/unknownSetting.util.js";

// Joi's own message for an unknown field repeats its name whole, and a body may carry a name of many thousands of
// characters: it is cut. A message a schema wrote itself (an unknown setting) is left as it is.
const toDetail = ({ type, message, context }: ValidationErrorItem): string => {
    const label = context?.label;

    if (type === "object.unknown" && label !== undefined && message === `"${label}" is not allowed`) {
        return `"${cutEchoedKey(label)}" is not allowed`;
    }

    return message;
};

export const validateBodyMiddleware = (schema: ObjectSchema) => (req: Request, res: Response, next: NextFunction) => {
    // Express 5 leaves req.body undefined when the request has no body, and Joi accepts undefined for an
    // object schema; validating an empty object instead reports the missing required fields.
    const { error, value } = schema.validate(req.body ?? {}, { abortEarly: false });

    if (error) {
        const details = error.details.map(toDetail);
        return next(new AppError(400, "Validation error", details));
    }

    req.validatedBody = value;
    next();
};
