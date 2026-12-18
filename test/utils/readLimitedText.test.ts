import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readLimitedText } from "../../src/v1/utils/readLimitedText.util.js";

// U+FEFF, made from its number so that no invisible character has to appear in this file
const BYTE_ORDER_MARK = String.fromCodePoint(0xfeff);
const encoder = new TextEncoder();

const bytes = (text: string): Uint8Array => encoder.encode(text);

// a stream that gives these chunks, in order, and ends
const streamOf = (chunks: Uint8Array[]): ReadableStream<Uint8Array> =>
    new ReadableStream<Uint8Array>({
        start(controller) {
            for (const chunk of chunks) {
                controller.enqueue(chunk);
            }

            controller.close();
        }
    });

// a stream that gives chunks of 16 KiB of "a" for as long as it is read from, and counts what happens to it
const endlessStream = (counts: { pulls: number; cancels: number }, cancel?: () => Promise<void>): ReadableStream<Uint8Array> =>
    new ReadableStream<Uint8Array>(
        {
            pull(controller) {
                counts.pulls++;
                controller.enqueue(new Uint8Array(16 * 1024).fill(97));
            },
            cancel() {
                counts.cancels++;
                return cancel?.();
            }
        },
        // nothing is read ahead: every pull is a read the function asked for
        { highWaterMark: 0 }
    );

describe("readLimitedText: a body within the limit", () => {
    it("returns the whole text, the chunks in order, and overLimit false", { timeout: 5000 }, async () => {
        const result = await readLimitedText(streamOf([bytes("hello "), bytes("wor"), bytes("ld")]), 100);

        assert.deepEqual(result, { text: "hello world", overLimit: false });
    });

    it("returns overLimit false for a body of exactly maxBytes bytes, in one chunk or in several", { timeout: 5000 }, async () => {
        assert.deepEqual(await readLimitedText(streamOf([bytes("abcdef")]), 6), { text: "abcdef", overLimit: false });
        assert.deepEqual(await readLimitedText(streamOf([bytes("abc"), bytes("de"), bytes("f")]), 6), { text: "abcdef", overLimit: false });
    });

    it("returns an empty text and overLimit false for a body that ends at once", { timeout: 5000 }, async () => {
        assert.deepEqual(await readLimitedText(streamOf([]), 10), { text: "", overLimit: false });
    });

    it("returns an empty text and overLimit false when there is no body at all (null, as for a 204)", { timeout: 5000 }, async () => {
        assert.deepEqual(await readLimitedText(null, 10), { text: "", overLimit: false });
    });
});

describe("readLimitedText: a body over the limit", () => {
    it("returns overLimit true and the first maxBytes bytes for a body of maxBytes + 1 bytes", { timeout: 5000 }, async () => {
        assert.deepEqual(await readLimitedText(streamOf([bytes("abcdefg")]), 6), { text: "abcdef", overLimit: true });
        assert.deepEqual(await readLimitedText(streamOf([bytes("abc"), bytes("def"), bytes("g")]), 6), { text: "abcdef", overLimit: true });
    });

    it("keeps only the first maxBytes bytes when the limit falls in the middle of a chunk", { timeout: 5000 }, async () => {
        const result = await readLimitedText(streamOf([bytes("ab"), bytes("cdefghijkl"), bytes("mn")]), 5);

        assert.deepEqual(result, { text: "abcde", overLimit: true });
    });

    it("cancels a source that never ends, once, after reading a bounded number of chunks, and says overLimit", { timeout: 5000 }, async () => {
        const counts = { pulls: 0, cancels: 0 };

        const result = await readLimitedText(endlessStream(counts), 100 * 1024);

        assert.equal(result.overLimit, true);
        assert.equal(result.text.length, 100 * 1024, "the first maxBytes bytes");
        assert.equal(counts.cancels, 1, "the source was told to stop, once");
        assert.ok(counts.pulls >= 7 && counts.pulls <= 10, `it read ${counts.pulls} chunks of 16 KiB for a limit of 100 KiB`);
    });

    it("does not let a cancel that fails replace the result", { timeout: 5000 }, async () => {
        const counts = { pulls: 0, cancels: 0 };

        const result = await readLimitedText(endlessStream(counts, () => Promise.reject(new Error("the connection could not be closed"))), 20 * 1024);

        assert.equal(result.overLimit, true);
        assert.equal(result.text.length, 20 * 1024);
        assert.equal(counts.cancels, 1);
    });

    it("turns a limit that falls in the middle of a character into the replacement character, like any invalid byte", { timeout: 5000 }, async () => {
        // "\u00f1" is two bytes: one byte of it is half a character
        const result = await readLimitedText(streamOf([bytes("\u00f1")]), 1);

        assert.deepEqual(result, { text: "\ufffd", overLimit: true });
    });
});

describe("readLimitedText: decoding", () => {
    it("decodes multibyte characters (a letter with a tilde, CJK, an emoji) delivered one byte per chunk exactly", { timeout: 5000 }, async () => {
        const text = "a\u00f1 \u65e5\u672c\u8a9e \u{1F600} z";
        const oneByteEach = [...bytes(text)].map((byte) => new Uint8Array([byte]));

        const result = await readLimitedText(streamOf(oneByteEach), 1000);

        assert.deepEqual(result, { text, overLimit: false });
    });

    it("decodes a character split across two chunks", { timeout: 5000 }, async () => {
        const emoji = bytes("\u{1F600}");

        const result = await readLimitedText(streamOf([emoji.slice(0, 2), emoji.slice(2)]), 100);

        assert.deepEqual(result, { text: "\u{1F600}", overLimit: false });
    });

    it("drops a leading byte order mark, as response.json() does", { timeout: 5000 }, async () => {
        const result = await readLimitedText(streamOf([new Uint8Array([0xef, 0xbb, 0xbf]), bytes("{\"a\":1}")]), 100);

        assert.deepEqual(result, { text: "{\"a\":1}", overLimit: false });
        assert.ok(!result.text.includes(BYTE_ORDER_MARK));
    });

    it("drops the byte order mark when it arrives split in two chunks", { timeout: 5000 }, async () => {
        const result = await readLimitedText(streamOf([new Uint8Array([0xef]), new Uint8Array([0xbb, 0xbf, 0x7b, 0x7d])]), 100);

        assert.deepEqual(result, { text: "{}", overLimit: false });
    });

    it("turns bytes that are not UTF-8 into the replacement character and does not throw", { timeout: 5000 }, async () => {
        const result = await readLimitedText(streamOf([new Uint8Array([0x61, 0xff, 0x62, 0xc3])]), 100);

        assert.deepEqual(result, { text: "a\ufffdb\ufffd", overLimit: false });
    });
});

describe("readLimitedText: a limit that is not a count of bytes", () => {
    // a source that counts its pulls: a refused limit must not read a byte. It ends after 20 chunks, so that a function that wrongly
    // accepts the limit ends too, instead of reading for ever.
    const countedStream = (counts: { pulls: number }): ReadableStream<Uint8Array> =>
        new ReadableStream<Uint8Array>(
            {
                pull(controller) {
                    if (++counts.pulls > 20) {
                        controller.close();
                        return;
                    }

                    controller.enqueue(bytes("abc"));
                }
            },
            { highWaterMark: 0 }
        );

    const invalidLimits: [string, number][] = [
        ["NaN", Number.NaN],
        ["-1", -1],
        ["1.5", 1.5],
        ["Infinity", Number.POSITIVE_INFINITY],
        ["-Infinity", Number.NEGATIVE_INFINITY],
        ["a number beyond the safe integers", Number.MAX_SAFE_INTEGER + 1]
    ];

    for (const [label, maxBytes] of invalidLimits) {
        it(`rejects with a RangeError, and reads nothing from the source, for a limit of ${label}`, { timeout: 5000 }, async () => {
            const counts = { pulls: 0 };

            await assert.rejects(readLimitedText(countedStream(counts), maxBytes), (error: unknown) => error instanceof RangeError);

            assert.equal(counts.pulls, 0, "the source was not read");
        });
    }

    it("rejects with a RangeError for an invalid limit even when there is no body", { timeout: 5000 }, async () => {
        await assert.rejects(readLimitedText(null, Number.NaN), (error: unknown) => error instanceof RangeError);
    });

    it("accepts a limit of 0: an empty body is within it", { timeout: 5000 }, async () => {
        assert.deepEqual(await readLimitedText(streamOf([]), 0), { text: "", overLimit: false });
    });

    it("accepts a limit of 0: one byte is over it, and nothing of it is kept", { timeout: 5000 }, async () => {
        assert.deepEqual(await readLimitedText(streamOf([bytes("a")]), 0), { text: "", overLimit: true });
    });
});

describe("readLimitedText: a source that fails", () => {
    const failingAfterOneChunk = (error: unknown): ReadableStream<Uint8Array> => {
        let pulls = 0;

        return new ReadableStream<Uint8Array>(
            {
                pull(controller) {
                    if (++pulls === 1) {
                        controller.enqueue(bytes("ab"));
                        return;
                    }

                    controller.error(error);
                }
            },
            { highWaterMark: 0 }
        );
    };

    it("rejects with the very TypeError a connection cut in the middle of the body gives", { timeout: 5000 }, async () => {
        const cut = new TypeError("terminated");

        await assert.rejects(readLimitedText(failingAfterOneChunk(cut), 100), (error: unknown) => error === cut);
    });

    it("rejects with the very AbortError an abort of the request gives", { timeout: 5000 }, async () => {
        const aborted = new DOMException("This operation was aborted", "AbortError");

        await assert.rejects(readLimitedText(failingAfterOneChunk(aborted), 100), (error: unknown) => error === aborted);
    });
});
