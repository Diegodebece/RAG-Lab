import type { Request, Response, NextFunction } from "express";
import { askDocumentService, searchDocumentService } from "../services/runs.service.js";
import { requireUserId } from "../utils/requireUserId.util.js";
import type { AskDocumentInput, SearchDocumentInput } from "../validators/runs.validator.js";

// A question runs within the request, waiting for its turn with the model. If the client disconnects before the response is
// sent, the signal takes the question out of the line, or stops the model's work. A client that is already gone when the
// controller starts (it hung up while the request waited in the middleware before it) never raises a "close" event again, so
// the signal is aborted at once when the response is closed or the connection is gone. req.destroyed does not say that: Node
// destroys the request stream once a compressed body has been read to its end, with the client still there.
const toCancelSignal = (req: Request<{ id: string }>, res: Response): AbortSignal => {
    const cancelled = new AbortController();
    res.on("close", () => {
        if (!res.writableFinished) {
            cancelled.abort();
        }
    });

    if (res.closed || req.socket.destroyed) {
        cancelled.abort();
    }

    return cancelled.signal;
};

// It answers 200: nothing can be fetched later, because no route reads a run back yet.
export const searchDocument = async (req: Request<{ id: string }>, res: Response, next: NextFunction) => {
    try {
        const signal = toCancelSignal(req, res);
        const run = await searchDocumentService(requireUserId(req), req.params.id, req.validatedBody as SearchDocumentInput, signal);
        return res.status(200).json({ success: true, message: "Search completed successfully", data: run });
    } catch (error) {
        next(error);
    }
};

export const askDocument = async (req: Request<{ id: string }>, res: Response, next: NextFunction) => {
    try {
        const signal = toCancelSignal(req, res);
        const run = await askDocumentService(requireUserId(req), req.params.id, req.validatedBody as AskDocumentInput, signal);
        return res.status(200).json({ success: true, message: "Question answered successfully", data: run });
    } catch (error) {
        next(error);
    }
};
