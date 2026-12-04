export interface HunkLine {
  position: number;
  kind: "header" | "added" | "removed" | "context";
  text: string;
  newLine: number | null;
  isCommented: boolean;
}

const HUNK_HEADER = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

export function parseDiffHunk({ hunk, commentedLineCount }: { hunk: string; commentedLineCount: number }): HunkLine[] {
  const rows = hunk.replace(/\n$/, "").split("\n");
  let nextNewLine = 1;
  const lines = rows.map((row, position): HunkLine => {
    const header = HUNK_HEADER.exec(row);
    if (header) {
      nextNewLine = Number(header[1]);
      return { position, kind: "header", text: row, newLine: null, isCommented: false };
    }
    if (row.startsWith("-")) {
      return { position, kind: "removed", text: row.slice(1), newLine: null, isCommented: false };
    }
    const newLine = nextNewLine;
    nextNewLine += 1;
    return {
      position,
      kind: row.startsWith("+") ? "added" : "context",
      text: row.slice(1),
      newLine,
      isCommented: false,
    };
  });
  return markCommentedLines(lines, commentedLineCount);
}

export function commentedLinesText(lines: readonly HunkLine[]): string {
  return lines
    .filter((line) => line.isCommented)
    .map((line) => line.text)
    .join("\n");
}

function markCommentedLines(lines: HunkLine[], commentedLineCount: number): HunkLine[] {
  const newFileIndexes = lines.flatMap((line, index) => (line.newLine === null ? [] : [index]));
  const commentedIndexes = new Set(newFileIndexes.slice(-commentedLineCount));
  return lines.map((line, index) => (commentedIndexes.has(index) ? { ...line, isCommented: true } : line));
}
