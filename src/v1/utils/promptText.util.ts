// What is done to a text somebody else wrote before it enters a prompt: the question, the filename and the chunks of a
// document (and, for the invisible characters, the model's own answer before a person reads it).

// Characters a person does not see and a model may read: the default-ignorable code points (zero-width and direction marks,
// soft hyphen, variation selectors, tag characters and the rest), the C0 and C1 controls except tab and line feed, the
// interlinear annotation marks, and surrogates without their pair (removing what stands between two of them must not join
// them into a hidden character). U+2028 and U+2029 are here to become a space. Written with escapes only.
const HIDDEN_CHARACTERS = /[\p{Default_Ignorable_Code_Point}\p{Cs}\u{0}-\u{8}\u{B}-\u{1F}\u{7F}-\u{9F}\u{2028}\u{2029}\u{FFF9}-\u{FFFB}]/gu;

// removing these would join the words around them
const SEPARATORS = new Set(["\u{2028}", "\u{2029}"]);

// The text without its invisible characters, and how many code points were removed or replaced. It is not a word filter:
// every visible character stays.
export const filterPromptText = (text: string): { text: string; removed: number } => {
    let removed = 0;

    const filtered = text.replace(HIDDEN_CHARACTERS, (character) => {
        removed += 1;
        return SEPARATORS.has(character) ? " " : "";
    });

    return { text: filtered, removed };
};

// The JSON text of a value with every "<" written as its escape. The models' special tokens (the ends of a turn, thinking,
// tool calls) start with "<", and the model server reads them as such wherever they appear in a message, so data could
// forge a turn with them. JSON.stringify writes "<" only inside a string, so parsing the result gives the value back.
export const toPromptJson = (value: unknown): string => JSON.stringify(value).replaceAll("<", "\\u003c");
