import { describe, expect, it } from "vitest";
import { type QuestionPosition, steppedQuestionId } from "./QuestionNav";

const questions: QuestionPosition[] = [
  { id: "a", open: true, offset: -900 },
  { id: "b", open: false, offset: -200 },
  { id: "c", open: true, offset: 0 },
  { id: "d", open: false, offset: 300 },
  { id: "e", open: true, offset: 600 },
];

describe("steppedQuestionId", () => {
  it("skips answered questions and the one already in place, wrapping at either end", () => {
    expect(steppedQuestionId({ questions, currentId: null, step: 1 })).toBe("e");
    expect(steppedQuestionId({ questions, currentId: null, step: -1 })).toBe("a");
    expect(steppedQuestionId({ questions, currentId: "e", step: 1 })).toBe("a");
    expect(steppedQuestionId({ questions, currentId: "a", step: -1 })).toBe("e");
  });

  it("steps from the last jump when the page can't scroll it into place", () => {
    const atBottom = questions.map((question) => (question.id === "c" ? { ...question, offset: 250 } : question));
    expect(steppedQuestionId({ questions: atBottom, currentId: "c", step: 1 })).toBe("e");
  });

  it("finds nothing once every question has an answer", () => {
    const answered = questions.map((question) => ({ ...question, open: false }));
    expect(steppedQuestionId({ questions: answered, currentId: null, step: 1 })).toBeNull();
  });
});
