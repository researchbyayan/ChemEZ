/*
 * Flashcard scheduling with FSRS-6 (Free Spaced Repetition Scheduler).
 *
 * The scheduling maths is a small TypeScript port of ts-fsrs 6.0.1 with its default settings
 * (90% retention, 1 min and 10 min learning steps, a 10 min relearning step, no random fuzz).
 * Source: https://github.com/open-spaced-repetition/ts-fsrs
 *
 * MIT License. Copyright (c) 2026 Open Spaced Repetition
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */

export type ReviewRating = 'again' | 'hard' | 'good' | 'easy';

export const REVIEW_RATINGS: readonly ReviewRating[] = ['again', 'hard', 'good', 'easy'] as const;

export interface StoredFsrsState {
  due: string;
  stability: number;
  difficulty: number;
  scheduled_days: number;
  learning_steps: number;
  reps: number;
  lapses: number;
  state: number;
  last_review?: string | null;
}

export interface Flashcard {
  id: string;
  topic: string;
  front: string;
  back: string;
  hint?: string;
  conversation_id?: string | null;
  due: string;
  fsrs: StoredFsrsState;
  reps: number;
  lapses: number;
  state: number;
  last_review?: string | null;
  created: string;
  updated: string;
}

export interface FlashcardListResponse {
  cards: Flashcard[];
  due_count: number;
  total_count: number;
  topics: string[];
}

export interface McqQuestion {
  id: string;
  kind: 'mcq';
  prompt: string;
  options: string[];
  correct_index: number;
  explanation?: string;
}

export interface ShortAnswerQuestion {
  id: string;
  kind: 'short_answer';
  prompt: string;
  model_answer: string;
  rubric: string[];
  explanation?: string;
}

export type QuizQuestion = McqQuestion | ShortAnswerQuestion;

export interface StudyQuiz {
  id: string;
  topic: string;
  title: string;
  conversation_id?: string | null;
  questions: QuizQuestion[];
  created: string;
  completed_at?: string | null;
  last_score?: number | null;
}

export interface RubricBreakdownItem {
  criterion: string;
  met: boolean;
  note?: string;
}

export interface QuestionGradeResult {
  question_id: string;
  kind: 'mcq' | 'short_answer';
  correct: boolean;
  score: number;
  selected_index?: number;
  correct_index?: number;
  correct_option?: string;
  answer?: string;
  feedback: string;
  explanation?: string;
  model_answer?: string;
  rubric?: string[];
  matched_criteria?: string[];
  missed_criteria?: string[];
  rubric_breakdown?: RubricBreakdownItem[];
  self_graded?: boolean;
  grading_failed?: boolean;
  error?: string;
}

export interface QuizCompletionResult {
  quiz_id: string;
  topic: string;
  total: number;
  correct: number;
  score: number;
  results: QuestionGradeResult[];
  quiz_result?: {
    id: string;
    topic: string;
    source: string;
    score: number;
    total: number;
    correct: number;
    created: string;
  };
}

export interface ScheduledReviewResult {
  rating: ReviewRating;
  due: string;
  intervalLabel: string;
  state: StoredFsrsState;
}

/** Card states, numbered as ts-fsrs stores them. */
export const State = { New: 0, Learning: 1, Review: 2, Relearning: 3 } as const;

const GRADE: Record<ReviewRating, number> = { again: 1, hard: 2, good: 3, easy: 4 };
const HARD = 2, EASY = 4;

// Default FSRS-6 weights.
const W = [
  0.212, 1.2931, 2.3065, 8.2956, 6.4133, 0.8334, 3.0194, 0.001, 1.8722, 0.1666, 0.796,
  1.4835, 0.0614, 0.2629, 1.6483, 0.6014, 1.8729, 0.5425, 0.0912, 0.0658, 0.1542,
];
const S_MIN = 0.001, S_MAX = 36500, MAX_INTERVAL = 36500, RETENTION = 0.9;
const MINUTE = 60_000, DAY = 86_400_000;

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);
const round8 = (value: number) => Math.round(value * 1e8) / 1e8;
const DECAY = -W[20];
const FACTOR = round8(Math.exp(Math.pow(DECAY, -1) * Math.log(0.9)) - 1);

const initialDifficulty = (grade: number) => round8(W[4] - Math.exp((grade - 1) * W[5]) + 1);

function nextDifficulty(difficulty: number, grade: number): number {
  const damped = round8((-W[6] * (grade - 3) * (10 - difficulty)) / 9);
  return clamp(round8(W[7] * initialDifficulty(EASY) + (1 - W[7]) * (difficulty + damped)), 1, 10);
}

/** New difficulty and stability after one rating, `elapsed` days after the last review. */
function nextMemory(card: StoredFsrsState, elapsed: number, grade: number): { difficulty: number; stability: number } {
  const { difficulty: d, stability: s } = card;
  // A new card, or a saved one whose numbers are unusable, starts from the first rating.
  if (d < 1 || s < S_MIN) {
    return { difficulty: clamp(initialDifficulty(grade), 1, 10), stability: W[grade - 1] };
  }
  let stability: number;
  if (elapsed === 0) {
    const change = Math.pow(s, -W[19]) * Math.exp(W[17] * (grade - 3 + W[18]));
    stability = round8(clamp(s * (grade >= HARD ? Math.max(change, 1) : change), S_MIN, S_MAX));
  } else {
    const recall = round8(Math.pow(1 + (FACTOR * elapsed) / s, DECAY));
    if (grade === 1) {
      const afterLapse = round8(clamp(
        W[11] * Math.pow(d, -W[12]) * (Math.pow(s + 1, W[13]) - 1) * Math.exp((1 - recall) * W[14]), S_MIN, S_MAX,
      ));
      stability = clamp(round8(s / Math.exp(W[17] * W[18])), S_MIN, afterLapse);
    } else {
      const growth = Math.exp(W[8]) * (11 - d) * Math.pow(s, -W[9]) * (Math.exp((1 - recall) * W[10]) - 1)
        * (grade === HARD ? W[15] : 1) * (grade === EASY ? W[16] : 1);
      stability = round8(clamp(s * (1 + growth), S_MIN, S_MAX));
    }
  }
  return { difficulty: nextDifficulty(d, grade), stability };
}

function intervalDays(stability: number): number {
  const days = Math.max(Math.round((stability / FACTOR) * (Math.pow(RETENTION, 1 / DECAY) - 1)), 1);
  return Math.min(days, MAX_INTERVAL);
}

/** Minutes until the next short step, or null when the card moves on to day-long intervals. */
function shortStep(state: number, step: number, grade: number): { minutes: number; next: number } | null {
  if (state === State.Review) return grade === 1 ? { minutes: 10, next: 0 } : null;
  const steps = state === State.Relearning ? [10] : [1, 10];
  if (step >= steps.length) return null;
  if (grade === 1) return { minutes: steps[0], next: 0 };
  if (grade === HARD) return { minutes: steps.length > 1 ? (steps[0] + steps[1]) / 2 : steps[0] * 1.5, next: step };
  if (grade === 3 && step + 1 < steps.length) return { minutes: steps[step + 1], next: step + 1 };
  return null;
}

/** Whole UTC calendar days between two times, never negative (the clock may have been moved back). */
function daysBetween(from: Date, to: Date): number {
  const day = (date: Date) => Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  return Math.max(0, Math.floor((day(to) - day(from)) / DAY));
}

function review(card: StoredFsrsState, now: Date, grade: number): StoredFsrsState {
  const elapsed = card.state !== State.New && card.last_review ? daysBetween(new Date(card.last_review), now) : 0;
  const memory = nextMemory(card, elapsed, grade);
  const next: StoredFsrsState = {
    ...card, ...memory, reps: card.reps + 1, last_review: now.toISOString(),
    lapses: card.lapses + (card.state === State.Review && grade === 1 ? 1 : 0),
  };
  const step = shortStep(card.state, card.learning_steps, grade);
  if (step) {
    next.state = card.state === State.Review ? State.Relearning : card.state === State.New ? State.Learning : card.state;
    next.learning_steps = step.next;
    next.scheduled_days = 0;
    next.due = new Date(now.getTime() + step.minutes * MINUTE).toISOString();
    return next;
  }
  let days = intervalDays(memory.stability);
  if (card.state === State.Review) {
    // Hard, Good and Easy always land on different days, in that order.
    for (let lower = HARD, floor = 0; lower <= grade; lower++) {
      floor = Math.min(Math.max(intervalDays(nextMemory(card, elapsed, lower).stability), floor ? floor + 1 : 0), MAX_INTERVAL);
      days = floor;
    }
  }
  next.state = State.Review;
  next.learning_steps = 0;
  next.scheduled_days = days;
  next.due = new Date(now.getTime() + days * DAY).toISOString();
  return next;
}

export function fsrsStateLabel(state: number): 'New' | 'Learning' | 'Review' | 'Relearning' {
  switch (state) {
    case State.Learning:
      return 'Learning';
    case State.Review:
      return 'Review';
    case State.Relearning:
      return 'Relearning';
    default:
      return 'New';
  }
}

export function createNewFsrsState(now: Date = new Date()): StoredFsrsState {
  return {
    due: now.toISOString(), stability: 0, difficulty: 0, scheduled_days: 0,
    learning_steps: 0, reps: 0, lapses: 0, state: State.New, last_review: null,
  };
}

function isoOr(value: string | null | undefined, fallback: string): string {
  const parsed = value ? Date.parse(value) : NaN;
  return Number.isNaN(parsed) ? fallback : new Date(parsed).toISOString();
}

/** A complete, usable schedule from whatever was saved. */
export function normalizeFsrsState(
  state: Partial<StoredFsrsState> | null | undefined,
  now: Date = new Date(),
): StoredFsrsState {
  const blank = createNewFsrsState(now);
  if (!state) return blank;
  const count = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0);
  return {
    due: isoOr(state.due, blank.due),
    stability: count(state.stability),
    difficulty: count(state.difficulty),
    scheduled_days: count(state.scheduled_days),
    learning_steps: Math.floor(count(state.learning_steps)),
    reps: Math.floor(count(state.reps)),
    lapses: Math.floor(count(state.lapses)),
    state: state.state === 1 || state.state === 2 || state.state === 3 ? state.state : State.New,
    last_review: state.last_review ? isoOr(state.last_review, blank.due) : null,
  };
}

export function formatIntervalMs(ms: number): string {
  const safeMs = Math.max(0, ms);
  const minutes = Math.round(safeMs / 60_000);
  if (minutes < 1) return '< 1m';
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(safeMs / 3_600_000);
  if (hours < 24) return `${hours}h`;
  const days = Math.round(safeMs / 86_400_000);
  if (days < 30) return `${days}d`;
  const months = Math.round(days / 30);
  if (months < 12) return `${months}mo`;
  const years = Math.round((days / 365) * 10) / 10;
  return `${years}y`;
}

export function scheduleCard(
  state: Partial<StoredFsrsState> | null | undefined,
  rating: ReviewRating,
  now: Date = new Date(),
): ScheduledReviewResult {
  const next = review(normalizeFsrsState(state, now), now, GRADE[rating]);
  return { rating, due: next.due, intervalLabel: formatIntervalMs(Date.parse(next.due) - now.getTime()), state: next };
}

export function previewCardIntervals(
  state: Partial<StoredFsrsState> | null | undefined,
  now: Date = new Date(),
): Record<ReviewRating, ScheduledReviewResult> {
  return {
    again: scheduleCard(state, 'again', now),
    hard: scheduleCard(state, 'hard', now),
    good: scheduleCard(state, 'good', now),
    easy: scheduleCard(state, 'easy', now),
  };
}

export function cardDueTime(card: { due?: string; fsrs?: Partial<StoredFsrsState> }): number {
  const raw = card.due ?? card.fsrs?.due;
  if (!raw) return 0;
  const parsed = Date.parse(raw);
  return Number.isNaN(parsed) ? 0 : parsed;
}

export function isCardDue(
  card: { due?: string; fsrs?: Partial<StoredFsrsState> },
  now: Date = new Date(),
): boolean {
  return cardDueTime(card) <= now.getTime();
}

export function getDueCards<T extends { due?: string; fsrs?: Partial<StoredFsrsState>; created?: string }>(
  cards: readonly T[],
  now: Date = new Date(),
): T[] {
  const nowMs = now.getTime();
  return cards
    .filter((card) => cardDueTime(card) <= nowMs)
    .sort((a, b) => {
      const diff = cardDueTime(a) - cardDueTime(b);
      if (diff !== 0) return diff;
      return (a.created ?? '').localeCompare(b.created ?? '');
    });
}

/** When the next card that is not due yet becomes due, or null if there is none. */
export function nextDueTime(cards: readonly { due?: string; fsrs?: Partial<StoredFsrsState> }[], now: Date = new Date()): number | null {
  const later = cards.map(cardDueTime).filter((time) => time > now.getTime());
  return later.length ? Math.min(...later) : null;
}

export function gradeMcqAnswer(
  question: Pick<McqQuestion, 'id' | 'options' | 'correct_index' | 'explanation'>,
  selectedIndex: number,
): QuestionGradeResult {
  if (!Number.isInteger(selectedIndex) || selectedIndex < 0 || selectedIndex >= question.options.length) {
    throw new RangeError('Selected option index is out of range.');
  }
  const correct = selectedIndex === question.correct_index;
  const correctOption = question.options[question.correct_index] ?? '';
  return {
    question_id: question.id,
    kind: 'mcq',
    correct,
    score: correct ? 1 : 0,
    selected_index: selectedIndex,
    correct_index: question.correct_index,
    correct_option: correctOption,
    feedback: question.explanation?.trim()
      || (correct ? 'Correct!' : `The correct answer is: ${correctOption}`),
    explanation: question.explanation ?? '',
  };
}

export function computeQuizSummary(
  results: readonly Pick<QuestionGradeResult, 'correct' | 'score'>[],
): { correct: number; total: number; score: number; percent: number } {
  const total = results.length;
  if (total === 0) {
    return { correct: 0, total: 0, score: 0, percent: 0 };
  }
  const correct = results.filter((r) => r.correct).length;
  const sumScore = results.reduce((acc, r) => acc + Math.max(0, Math.min(1, Number(r.score ?? 0))), 0);
  const score = Math.round((sumScore / total) * 10000) / 10000;
  return {
    correct,
    total,
    score,
    percent: Math.round(score * 100),
  };
}
