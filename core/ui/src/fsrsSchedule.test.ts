import {describe, expect, it} from 'vitest';
import {
  State, computeQuizSummary, createNewFsrsState, formatIntervalMs, fsrsStateLabel, getDueCards, gradeMcqAnswer,
  isCardDue, nextDueTime, normalizeFsrsState, previewCardIntervals, scheduleCard, type ReviewRating,
} from './fsrsSchedule';

const now = new Date('2026-05-01T12:00:00.000Z');

describe('FSRS-6 scheduling', () => {
  it('gives the same results as ts-fsrs 6.0.1 over a full review history', () => {
    // Expected values recorded from ts-fsrs 6.0.1 with fuzz off; each review happens when the card is due.
    const history: [ReviewRating, number, number, number, number, string][] = [
      ['good', 2.3065, 2.11810397, 0, 1, '2026-05-01T12:10:00.000Z'],
      ['good', 2.3065, 2.11121424, 2, 2, '2026-05-03T12:10:00.000Z'],
      ['good', 10.97104786, 2.1043314, 11, 2, '2026-05-14T12:10:00.000Z'],
      ['hard', 32.22801722, 4.74371562, 32, 2, '2026-06-15T12:10:00.000Z'],
      ['again', 2.40178967, 8.25752343, 0, 3, '2026-06-15T12:20:00.000Z'],
      ['hard', 2.40178967, 8.82849122, 0, 3, '2026-06-15T12:35:00.000Z'],
      ['good', 2.40178967, 8.8148911, 2, 2, '2026-06-17T12:35:00.000Z'],
      ['easy', 6.4059615, 8.4041113, 6, 2, '2026-06-23T12:35:00.000Z'],
      ['good', 12.67812373, 8.39093556, 13, 2, '2026-07-06T12:35:00.000Z'],
    ];
    let state = createNewFsrsState(now), at = now;
    for (const [rating, stability, difficulty, days, cardState, due] of history) {
      state = scheduleCard(state, rating, at).state;
      expect([rating, state.stability, state.difficulty, state.scheduled_days, state.state, state.due])
        .toEqual([rating, stability, difficulty, days, cardState, due]);
      at = new Date(state.due);
    }
    expect([state.reps, state.lapses]).toEqual([history.length, 1]);
  });

  it('starts a new card with short steps and lets Easy skip them', () => {
    const previews = previewCardIntervals(createNewFsrsState(now), now);
    expect([previews.again, previews.hard, previews.good, previews.easy].map((item) => item.intervalLabel)).toEqual(['1m', '6m', '10m', '8d']);
    expect(previews.good.state.state).toBe(State.Learning);
    expect(previews.easy.state.state).toBe(State.Review);
  });

  it('keeps working when a saved schedule is damaged or the clock was moved back', () => {
    expect(normalizeFsrsState({due: 'bad', stability: Number.NaN, state: 9}, now)).toEqual(createNewFsrsState(now));
    const odd = scheduleCard({state: State.Review, stability: 0, difficulty: 0, last_review: '2026-06-01T00:00:00Z'}, 'good', now);
    expect(Number.isFinite(Date.parse(odd.due))).toBe(true);
    expect(odd.state.stability).toBeGreaterThan(0);
  });

  it('names card states', () => {
    expect([0, 1, 2, 3].map(fsrsStateLabel)).toEqual(['New', 'Learning', 'Review', 'Relearning']);
  });
});

describe('due cards', () => {
  const cards = [
    {id: 'later', due: '2026-05-05T12:00:00.000Z', created: 'a'},
    {id: 'now', due: '2026-05-01T12:00:00.000Z', created: 'b'},
    {id: 'overdue', due: '2026-04-30T10:00:00.000Z', created: 'c'},
  ];
  it('lists due cards oldest first and knows when the next one is due', () => {
    expect(cards.map((card) => isCardDue(card, now))).toEqual([false, true, true]);
    expect(getDueCards(cards, now).map((card) => card.id)).toEqual(['overdue', 'now']);
    expect(nextDueTime(cards, now)).toBe(Date.parse(cards[0].due));
    expect(nextDueTime(cards.slice(1), now)).toBeNull();
  });
  it('writes short intervals', () => {
    const minute = 60_000, day = 86_400_000;
    expect([minute / 4, 10 * minute, 180 * minute, 4 * day, 60 * day, 400 * day].map(formatIntervalMs)).toEqual(['< 1m', '10m', '3h', '4d', '2mo', '1.1y']);
  });
});

it('grades multiple choice and averages partial credit', () => {
  const question = {id: 'q', options: ['Linear', 'Trigonal pyramidal', 'Tetrahedral'], correct_index: 1, explanation: 'NH3 has one lone pair.'};
  expect(gradeMcqAnswer(question, 1)).toMatchObject({correct: true, score: 1, correct_option: 'Trigonal pyramidal'});
  expect(gradeMcqAnswer(question, 0)).toMatchObject({correct: false, score: 0, correct_index: 1});
  expect(() => gradeMcqAnswer(question, 9)).toThrow(RangeError);
  expect(computeQuizSummary([{correct: true, score: 1}, {correct: false, score: 0.5}, {correct: false, score: 0}]))
    .toEqual({correct: 1, total: 3, score: 0.5, percent: 50});
});
