import { describe, expect, it } from "vitest";
import { commentedLinesText, parseDiffHunk } from "./diffHunk";

const HUNK = [
  "@@ -10,3 +20,4 @@ function f() {",
  " const a = 1;",
  "-const b = 2;",
  "+const b = 3;",
  "+const c = 4;",
].join("\n");

describe("parseDiffHunk", () => {
  it("numbers new-file lines from the hunk header and marks the commented lines at its end", () => {
    const lines = parseDiffHunk({ hunk: HUNK, commentedLineCount: 2 });

    expect(lines.map(({ kind, newLine, isCommented }) => ({ kind, newLine, isCommented }))).toEqual([
      { kind: "header", newLine: null, isCommented: false },
      { kind: "context", newLine: 20, isCommented: false },
      { kind: "removed", newLine: null, isCommented: false },
      { kind: "added", newLine: 21, isCommented: true },
      { kind: "added", newLine: 22, isCommented: true },
    ]);
    expect(commentedLinesText(lines)).toBe("const b = 3;\nconst c = 4;");
  });
});
