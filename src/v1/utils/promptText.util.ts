// What is done to a text somebody else wrote before it enters a prompt: the question, the filename and the chunks of a
// document (and, for the invisible characters, the model's own answer before a person reads it).

// Characters a person does not see, or cannot tell what they are, and a model may read. Written with escapes only, in two
// groups; the first is captured, and becomes a space, so that the words on its two sides stay apart: the line and paragraph
// separators, VT, FF, NEL and a CR that is not part of a line ending, the blank braille pattern (U+2800), the object
// replacement character, the two hieroglyph blanks and the private-use code points. The second is deleted: the
// default-ignorable code points (zero-width and direction marks, soft hyphen, variation selectors, tag characters and the
// rest), the other C0 and C1 controls except tab and line feed, the interlinear annotation marks, the noncharacters, the
// invisible musical, Khitan and hieroglyph format characters, surrogates without their pair (removing what stands between two
// of them must not join them into a hidden character) and, last, the CR of a CR LF.
const HIDDEN_CHARACTERS = /([\u{B}\u{C}\u{85}\u{2028}\u{2029}\u{2800}\u{FFFC}\u{13441}\u{13442}\p{Co}]|\r(?!\n))|[\p{Default_Ignorable_Code_Point}\p{Noncharacter_Code_Point}\p{Cs}\u{0}-\u{8}\u{E}-\u{1F}\u{7F}-\u{9F}\u{FFF9}-\u{FFFB}\u{13430}-\u{1343F}\u{16FE4}\u{1D159}]|\r/gu;

// The text without those characters, and how many code points were removed or replaced. It is not a word filter: the words of
// the text stay. Private use, U+2800 and U+FFFC may draw something in some fonts, and are replaced all the same, since what
// they draw cannot be known here.
export const filterPromptText = (text: string): { text: string; removed: number } => {
    let removed = 0;

    const filtered = text.replace(HIDDEN_CHARACTERS, (_character, spaced: string | undefined) => {
        removed += 1;
        return spaced === undefined ? "" : " ";
    });

    return { text: filtered, removed };
};

// The JSON text of a value with every "<" written as its escape. The models' special tokens (the ends of a turn, thinking,
// tool calls) start with "<", and the model server reads them as such wherever they appear in a message, so data could
// forge a turn with them. JSON.stringify writes "<" only inside a string, so parsing the result gives the value back.
export const toPromptJson = (value: unknown): string => JSON.stringify(value).replaceAll("<", "\\u003c");
