// What an answer holds that a viewer of Markdown or HTML would turn into a link, an image or an element (audit finding O1). The
// answer is never changed: the response only says so, and citations.util.ts uses the reference definitions. The model writes
// these texts, so every check here takes linear time on any of them.

const LINE_BREAK = /\r\n?|\n/g;

// one block quote or list mark before what a line says, with the spaces after it
const CONTAINER_MARK = /(?:>|(?:[-+*]|\d{1,9}[.)])(?=[ \t]))[ \t]*/y;

// Where a definition points, after its colon: on the same line or the next one (behind its block quote marks), in <> or as a
// run without spaces, with nothing after it on its line but a title. "[F1]: The lantern is green" is a sentence, not one.
// A run does not start with ">": no character skipped before it may also start it, or a long run of marks takes quadratic time.
const DESTINATION = /[ \t]*(?:(?:\r\n?|\n)[ \t>]*)?(?:<[^<>\r\n]*>|[^<>\s]\S*)(?=[ \t]*(?:[\r\n]|$)|[ \t]+(?:"[^"\\]*(?:\\[\s\S][^"\\]*)*"|'[^'\\]*(?:\\[\s\S][^'\\]*)*'|\([^()\\]*(?:\\[\s\S][^()\\]*)*\))[ \t]*(?:[\r\n]|$))/y;

// where a sticky pattern ends when it is found at a position, or null
const endOfMatch = (pattern: RegExp, text: string, position: number): number | null => {
    pattern.lastIndex = position;

    return pattern.test(text) ? pattern.lastIndex : null;
};

// Whether a line of the text is a link reference definition ("[label]: address"), which makes every "[label]" of the text a
// link. `indent` is what may stand at the start of the line and `labelAndColon` the labels looked for, both sticky patterns.
export const hasLinkDefinition = (text: string, indent: RegExp, labelAndColon: RegExp): boolean => {
    const lineStarts = [0, ...Array.from(text.matchAll(LINE_BREAK), (match) => match.index + match[0].length)];

    return lineStarts.some((lineStart) => {
        let position = endOfMatch(indent, text, lineStart);

        if (position === null) {
            return false;
        }

        let afterMark = endOfMatch(CONTAINER_MARK, text, position);

        while (afterMark !== null) {
            position = afterMark;
            afterMark = endOfMatch(CONTAINER_MARK, text, position);
        }

        const afterColon = endOfMatch(labelAndColon, text, position);

        return afterColon !== null && endOfMatch(DESTINATION, text, afterColon) !== null;
    });
};

// any label, after any indentation: for a warning, too much is better than too little
const ANY_INDENT = /[ \t]*/y;
const ANY_DEFINITION = /\[[^[\]\\]*(?:\\[\s\S][^[\]\\]*)*\]:/y;

// <https://...>, <mailto:...> and <name@host>
const AUTOLINK = /<(?:[a-z][a-z0-9+.-]{1,31}:[^<>\s]*|[^<>\s@]+@[^<>\s@]+)>/i;

// an address that viewers link as it stands: http, https, www and a name at a host
const BARE_ADDRESS = /\bhttps?:\/\/[^\s]|\bwww\.[^\s.]|[\w.+-]@[\w-]+\.[\w-]/i;

// the start of an HTML tag or comment; it is one when a ">" comes later
const TAG_START = /<(?:!--|\/?[a-z][a-z0-9-]*(?=[\s/>]))/i;

// a link or an image with its address in place: "](" after a "["
const hasInlineLink = (text: string): boolean => {
    const open = text.indexOf("[");

    return open !== -1 && text.indexOf("](", open + 1) !== -1;
};

const hasTag = (text: string): boolean => {
    const start = TAG_START.exec(text);

    return start !== null && text.indexOf(">", start.index + 1) !== -1;
};

export const hasLinksOrMarkup = (text: string): boolean =>
    hasInlineLink(text)
    || AUTOLINK.test(text)
    || BARE_ADDRESS.test(text)
    || hasTag(text)
    || hasLinkDefinition(text, ANY_INDENT, ANY_DEFINITION);
