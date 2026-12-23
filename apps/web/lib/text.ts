/**
 * Keeps a piece of a line in its own direction. Without it `Lina · 8 hours` reads
 * wrong in an Arabic line, because the number is taken as a part of the name.
 */
export const apart = (piece: string | false | null | undefined) => `\u2068${piece || ""}\u2069`;
