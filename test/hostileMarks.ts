// The input that makes String.prototype.normalize quadratic: a long run of combining marks in the wrong canonical order
// (U+0301 has combining class 230 and U+0316 has 220, so every U+0316 has to move before every U+0301). It is 40,001 units;
// without a bound on the run it takes seconds, with one a few milliseconds. Built from code points, so that no combining
// character has to appear in a file.
export const HOSTILE_MARKS = `a${String.fromCodePoint(0x301).repeat(20_000)}${String.fromCodePoint(0x316).repeat(20_000)}`;

export const HOSTILE_TIME_BOUND_MS = 1000;
