import type { ReviewView } from "@timthink/server";
import { type DocQuestion, questionsIn } from "@timthink/server/shared";
import { Check, ChevronDown, ChevronUp, CircleHelp } from "lucide-react";
import { type ReactNode, useMemo, useRef } from "react";
import { pluralise } from "../lib/format";
import { useKeyShortcut } from "../lib/shortcuts";
import { useToast } from "../lib/toast";
import { questionAnchorId } from "../markdown/QuestionCard";
import { useRequiredReview } from "../review/ReviewContext";
import { answersFor } from "../review/reviewModel";

const ALIGNED_TOLERANCE_PX = 4;

export interface QuestionPosition {
  id: string;
  open: boolean;
  offset: number;
}

interface QuestionNavProps {
  raw: string;
  scrollContainerId: string;
}

export function QuestionNav({ raw, scrollContainerId }: QuestionNavProps) {
  const toast = useToast();
  const { review } = useRequiredReview();
  const lastJumpedId = useRef<string | null>(null);
  const askedQuestions = useMemo(() => questionsIn(raw), [raw]);
  const questionIds = askedQuestions.flatMap((question) => question.id ?? []);
  const openIds = new Set(
    askedQuestions.filter((question) => !hasAnswer(review, question)).flatMap((question) => question.id ?? []),
  );
  const hasQuestions = questionIds.length > 0;

  const jump = (step: 1 | -1) => {
    const container = document.getElementById(scrollContainerId);
    if (!container) {
      return;
    }
    const questions = questionPositions({ questionIds, openIds, container });
    const jumped = questions.find((question) => question.id === lastJumpedId.current);
    const currentId = jumped && isOnScreen(jumped, container) ? jumped.id : null;
    const targetId = steppedQuestionId({ questions, currentId, step });
    if (!targetId) {
      toast("Every question has an answer");
      return;
    }
    lastJumpedId.current = targetId;
    document.getElementById(questionAnchorId(targetId))?.scrollIntoView({ block: "start", behavior: "smooth" });
  };
  useKeyShortcut("N", () => jump(1), hasQuestions);
  useKeyShortcut("P", () => jump(-1), hasQuestions);

  if (!hasQuestions) {
    return null;
  }
  const answeredCount = questionIds.length - openIds.size;
  const allAnswered = openIds.size === 0;
  return (
    <div className="flex h-8 items-center rounded-button border border-line-soft text-meta font-medium text-ink-64">
      <span className="flex items-center gap-2 pr-1.5 pl-3 tabular-nums">
        {allAnswered ? (
          <Check className="size-3.5 text-ok-ink" strokeWidth={2} aria-hidden />
        ) : (
          <CircleHelp className="size-3.5 text-accent-ink" strokeWidth={2} aria-hidden />
        )}
        {answeredCount} of {pluralise(questionIds.length, "question")} answered
      </span>
      <StepButton label="Previous open question" shortcut="⇧P" disabled={allAnswered} onClick={() => jump(-1)}>
        <ChevronUp className="size-3.5" strokeWidth={2} aria-hidden />
      </StepButton>
      <StepButton label="Next open question" shortcut="⇧N" disabled={allAnswered} onClick={() => jump(1)}>
        <ChevronDown className="size-3.5" strokeWidth={2} aria-hidden />
      </StepButton>
    </div>
  );
}

export function steppedQuestionId({
  questions,
  currentId,
  step,
}: {
  questions: readonly QuestionPosition[];
  currentId: string | null;
  step: 1 | -1;
}): string | null {
  const ordered = step === 1 ? questions : [...questions].reverse();
  const currentIndex = ordered.findIndex((question) => question.id === currentId);
  const isAhead = (question: QuestionPosition, index: number) =>
    currentIndex === -1 ? step * question.offset > ALIGNED_TOLERANCE_PX : index > currentIndex;
  const next = ordered.find((question, index) => question.open && isAhead(question, index));
  return (next ?? ordered.find((question) => question.open))?.id ?? null;
}

function StepButton({
  label,
  shortcut,
  disabled,
  onClick,
  children,
}: {
  label: string;
  shortcut: string;
  disabled: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={`${label} (${shortcut})`}
      className="grid h-full w-7 place-items-center text-ink-64 transition-colors duration-150 last:rounded-r-button hover:bg-bg-sunken hover:text-ink disabled:pointer-events-none disabled:opacity-40"
    >
      {children}
    </button>
  );
}

function hasAnswer(review: ReviewView | undefined, question: DocQuestion): boolean {
  const { draft, latest } = answersFor(review, question);
  return draft !== null || latest !== null;
}

function questionPositions({
  questionIds,
  openIds,
  container,
}: {
  questionIds: readonly string[];
  openIds: ReadonlySet<string>;
  container: HTMLElement;
}): QuestionPosition[] {
  const containerTop = container.getBoundingClientRect().top;
  return questionIds.flatMap((id) => {
    const card = document.getElementById(questionAnchorId(id));
    if (!card) {
      return [];
    }
    const scrollMargin = Number.parseFloat(getComputedStyle(card).scrollMarginTop) || 0;
    return [{ id, open: openIds.has(id), offset: card.getBoundingClientRect().top - containerTop - scrollMargin }];
  });
}

function isOnScreen(question: QuestionPosition, container: HTMLElement): boolean {
  return question.offset > -container.clientHeight && question.offset < container.clientHeight;
}
