// The input that makes String.prototype.normalize quadratic: a long run of combining marks in the wrong canonical order
// (U+0301 has combining class 230 and U+0316 has 220, so every U+0316 has to move before every U+0301). It is 40,001 units;
// without a bound on the run it takes seconds, with one a few milliseconds. Built from code points, so that no combining
// character has to appear in a file.
export const HOSTILE_MARKS = `a${String.fromCodePoint(0x301).repeat(20_000)}${String.fromCodePoint(0x316).repeat(20_000)}`;

export const HOSTILE_TIME_BOUND_MS = 1000;

// U+16D68, a Kirat Rai vowel sign, is not a mark (\p{M}) and decomposes into two of U+16D67, which join what is before them:
// a run of it is quadratic too (80,000 units here)
export const HOSTILE_JOINERS = String.fromCodePoint(0x16d68).repeat(40_000);

// runs of 30 of it, each after the Hangul vowel U+1161, which joins what is before it as well: no run of U+16D68 is over
// the limit, and together they are one run (about 100,000 units)
export const HOSTILE_BRIDGED_RUNS = `${String.fromCodePoint(0x1161)}${String.fromCodePoint(0x16d68).repeat(30)}`.repeat(1640);
