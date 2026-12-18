// Reads the body of an answer as text, and stops reading once it is larger than maxBytes: a server that sends a body without
// an end cannot make the API hold it in memory. Returns the first maxBytes bytes and overLimit true when the body was larger,
// and the whole text and overLimit false when it was not. A missing body (null, as for a 204) is an empty text.
//
// The text is decoded once, from all the bytes, with the decoder's defaults: a byte order mark is dropped and bytes that are
// not UTF-8 become U+FFFD, which is what response.json() and response.text() do. A limit that falls in the middle of a
// character gives U+FFFD for that half. An error of the stream (a connection cut, an abort) is not caught here: it reaches
// the caller as it is, so the caller can tell a cut from an abort.
export const readLimitedText = async (body: ReadableStream<Uint8Array> | null, maxBytes: number): Promise<{ text: string; overLimit: boolean }> => {
    if (body === null) {
        return { text: "", overLimit: false };
    }

    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    let received = 0;
    let overLimit = false;

    while (true) {
        const { done, value } = await reader.read();

        if (done) {
            break;
        }

        if (received + value.byteLength > maxBytes) {
            // keep only what fits, and tell the source to stop
            chunks.push(value.subarray(0, maxBytes - received));
            received = maxBytes;
            overLimit = true;

            try {
                await reader.cancel();
            } catch {
                // a source that fails to close does not change what was read: the result is already known, and the caller
                // learns about the body from overLimit
            }

            break;
        }

        chunks.push(value);
        received += value.byteLength;
    }

    const bytes = new Uint8Array(received);
    let offset = 0;

    for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
    }

    return { text: new TextDecoder().decode(bytes), overLimit };
};
