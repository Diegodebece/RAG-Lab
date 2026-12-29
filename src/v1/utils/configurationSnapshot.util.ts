import { createHash } from "node:crypto";
import { ANSWER_FIXED } from "../config/answers.config.js";
import { RETRIEVAL_SETTING_KEYS, SETTING_KEYS } from "../config/configuration.config.js";
import type { AnswerSnapshot } from "../types/answers.type.js";
import type { ConfigurationSettings, ConfigurationSnapshot, SettingKey } from "../types/configuration.type.js";
import type { RetrievalSnapshot } from "../types/runs.type.js";

const isPlainObject = (value: object): value is Record<string, unknown> => {
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
};

// The text of a value as JSON with the keys sorted at every level and no spaces, so the same configuration always gives
// the same text (and the same hash) whatever order its keys arrived in. Only what JSON can hold is accepted: a value
// that JSON.stringify would silently drop or turn into null (undefined, a function, NaN, an infinity, a hole in an array) is an error here,
// because a snapshot that lost a value would hash like one that never had it.
export const toCanonicalJson = (value: unknown): string => {
    if (value === null) {
        return "null";
    }

    switch (typeof value) {
        case "string":
            return JSON.stringify(value);
        case "boolean":
            return value ? "true" : "false";
        case "number":
            if (!Number.isFinite(value)) {
                throw new TypeError("A configuration snapshot cannot hold NaN or an infinity");
            }
            return JSON.stringify(value);
        case "object": {
            if (Array.isArray(value)) {
                // a hole is not a value JSON can hold: map would skip it and the join would write nothing in its place
                for (let index = 0; index < value.length; index += 1) {
                    if (!Object.hasOwn(value, index)) {
                        throw new TypeError("A configuration snapshot cannot hold an array with holes");
                    }
                }

                return `[${value.map(toCanonicalJson).join(",")}]`;
            }

            if (!isPlainObject(value)) {
                throw new TypeError("A configuration snapshot can hold only plain objects");
            }

            const members = Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${toCanonicalJson(value[key])}`);
            return `{${members.join(",")}}`;
        }
        default:
            throw new TypeError(`A configuration snapshot cannot hold a value of type ${typeof value}`);
    }
};

// SHA-256 of the text as UTF-8, in lowercase hexadecimal
export const hashSnapshotText = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

// A copy of the snapshot that nothing can change: the snapshot and its settings are frozen, so a question that runs
// with it cannot alter what it later stores as the configuration it used.
export const freezeSnapshot = (snapshot: ConfigurationSnapshot): Readonly<ConfigurationSnapshot> =>
    Object.freeze({ version: snapshot.version, settings: Object.freeze({ ...snapshot.settings }) });

// the value of one setting, copied from the full settings (generic, so each key keeps its own type)
const copySetting = <K extends SettingKey>(target: Partial<ConfigurationSettings>, source: Readonly<ConfigurationSettings>, key: K): void => {
    target[key] = source[key];
};

// The named settings and no others, frozen. The keys are copied one by one as own properties of the full settings, never
// spread or read through the prototype, so nothing but those can get in.
const copySettings = <K extends SettingKey>(keys: readonly K[], source: Readonly<ConfigurationSettings>): Readonly<Pick<ConfigurationSettings, K>> => {
    const settings: Partial<ConfigurationSettings> = {};

    for (const key of keys) {
        if (Object.hasOwn(source, key)) {
            copySetting(settings, source, key);
        }
    }

    // the resolver gave all the settings, checked against the caps, so the copy is complete
    return Object.freeze(settings as Pick<ConfigurationSettings, K>);
};

// What a search runs with and stores: { kind: "retrieval", version, settings } with the six retrieval settings and not the five
// answer ones, frozen. Two searches that differ only in an answer setting give the same text and the same hash.
export const toRetrievalSnapshot = (snapshot: Readonly<ConfigurationSnapshot>): Readonly<RetrievalSnapshot> =>
    Object.freeze({ kind: "retrieval", version: snapshot.version, settings: copySettings(RETRIEVAL_SETTING_KEYS, snapshot.settings) });

// What an answer runs with and stores: { kind: "answer", version, settings, fixed } with all the settings and the values of
// the request that are not settings, frozen.
export const toAnswerSnapshot = (snapshot: Readonly<ConfigurationSnapshot>): Readonly<AnswerSnapshot> =>
    Object.freeze({ kind: "answer", version: snapshot.version, settings: copySettings(SETTING_KEYS, snapshot.settings), fixed: ANSWER_FIXED });
