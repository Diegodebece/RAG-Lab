import { AppError } from "./appError.util.js";

// The model server refused a prompt that does not fit the model's context: the estimate made before sending can fall short for
// a text whose dense part is small next to the rest. The message is fixed, with nothing of what the model server wrote.
export class ModelContextOverflowError extends AppError {
    constructor() {
        super(400, "The prompt does not fit the model's context. Lower topK, neighborWindow, chunkSize or maxTokens");
        this.name = "ModelContextOverflowError";
    }
}
