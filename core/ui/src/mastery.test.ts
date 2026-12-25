import { describe, expect, test } from 'vitest';
import {
  EMPTY_MASTERY_SUMMARY,
  filterMasteryBySource,
  formatPercent,
  formatRelativeDate,
  normalizeMasterySummary,
  normalizeTopicKey,
  preferredPracticeSource,
  sortMasteryTopics,
  sourceLabel,
  tierForMastery,
  tierLabel,
  type MasterySummary,
  type MasteryTopic,
} from './mastery';

const sampleSummary: MasterySummary = {
  overall: {
    mastery: 66.5,
    tier: 'developing',
    tier_label: 'Developing',
    topics_count: 3,
    mastered_count: 1,
    attempts: 4,
    total_questions: 16,
    total_correct: 11,
    accuracy: 68.8,
    last_practiced: '2026-05-10T12:00:00Z',
  },
  topics: [
    {
      key: 'reaction rates',
      topic: 'Reaction Rates',
      mastery: 35,
      weighted_accuracy: 35,
      accuracy: 40,
      tier: 'novice',
      tier_label: 'Novice',
      attempts: 1,
      total_questions: 5,
      total_correct: 2,
      last_practiced: '2026-05-08T12:00:00Z',
      sources: {
        quiz: {
          attempts: 1,
          total_questions: 5,
          total_correct: 2,
          accuracy: 40,
          mastery: 35,
          tier: 'novice',
          tier_label: 'Novice',
          last_practiced: '2026-05-08T12:00:00Z',
        },
      },
    },
    {
      key: 'acids and bases',
      topic: 'Acids and Bases',
      mastery: 72.5,
      weighted_accuracy: 72.5,
      accuracy: 75,
      tier: 'proficient',
      tier_label: 'Proficient',
      attempts: 2,
      total_questions: 6,
      total_correct: 4,
      last_practiced: '2026-05-10T12:00:00Z',
      sources: {
        flashcard: {
          attempts: 1,
          total_questions: 3,
          total_correct: 2,
          accuracy: 66.7,
          mastery: 58.7,
          tier: 'developing',
          tier_label: 'Developing',
          last_practiced: '2026-05-09T12:00:00Z',
        },
        guide_me: {
          attempts: 1,
          total_questions: 3,
          total_correct: 2,
          accuracy: 66.7,
          mastery: 80,
          tier: 'proficient',
          tier_label: 'Proficient',
          last_practiced: '2026-05-10T12:00:00Z',
        },
      },
    },
    {
      key: 'periodic trends',
      topic: 'Periodic Trends',
      mastery: 92,
      weighted_accuracy: 92,
      accuracy: 100,
      tier: 'mastered',
      tier_label: 'Mastered',
      attempts: 1,
      total_questions: 5,
      total_correct: 5,
      last_practiced: '2026-05-09T18:00:00Z',
      sources: {
        guide_me: {
          attempts: 1,
          total_questions: 5,
          total_correct: 5,
          accuracy: 100,
          mastery: 92,
          tier: 'mastered',
          tier_label: 'Mastered',
          last_practiced: '2026-05-09T18:00:00Z',
        },
      },
    },
  ],
  recent: [
    {
      id: 'r1',
      topic: 'Acids and Bases',
      topic_key: 'acids and bases',
      source: 'guide_me',
      score: 0.67,
      percent: 67,
      correct: 2,
      total: 3,
      details: null,
      created: '2026-05-10T12:00:00Z',
    },
    {
      id: 'r2',
      topic: 'Periodic Trends',
      topic_key: 'periodic trends',
      source: 'guide_me',
      score: 1,
      percent: 100,
      correct: 5,
      total: 5,
      details: null,
      created: '2026-05-09T18:00:00Z',
    },
    {
      id: 'r3',
      topic: 'Acids and Bases',
      topic_key: 'acids and bases',
      source: 'flashcard',
      score: 0.67,
      percent: 67,
      correct: 2,
      total: 3,
      details: null,
      created: '2026-05-09T12:00:00Z',
    },
    {
      id: 'r4',
      topic: 'Reaction Rates',
      topic_key: 'reaction rates',
      source: 'quiz',
      score: 0.4,
      percent: 40,
      correct: 2,
      total: 5,
      details: null,
      created: '2026-05-08T12:00:00Z',
    },
  ],
};

describe('mastery helpers', () => {
  test('normalizes topic keys consistently', () => {
    expect(normalizeTopicKey('  Acids   and Bases ')).toBe('acids and bases');
    expect(normalizeTopicKey('SN2\tReactions')).toBe('sn2 reactions');
  });

  test('computes mastery tiers including Just started below 3 answers', () => {
    expect(tierForMastery(100, 0)).toBe('just_started');
    expect(tierForMastery(100, 2)).toBe('just_started');
    expect(tierForMastery(44.9, 3)).toBe('novice');
    expect(tierForMastery(45, 3)).toBe('developing');
    expect(tierForMastery(70, 4)).toBe('proficient');
    expect(tierForMastery(85, 5)).toBe('mastered');
    expect(tierForMastery(Number.NaN, 5)).toBe('novice');
    expect(tierLabel('just_started')).toBe('Just started');
    expect(tierLabel('mastered')).toBe('Mastered');
  });

  test('formats percentages, accuracy, source labels, and relative dates', () => {
    expect(formatPercent(84.6)).toBe('85%');
    expect(formatPercent(120)).toBe('100%');
    expect(formatPercent(-5)).toBe('0%');
    expect(sourceLabel('flashcard')).toBe('Flashcards');
    expect(sourceLabel('quiz')).toBe('Quizzes');
    expect(sourceLabel('guide_me')).toBe('Guide Me');

    const now = Date.parse('2026-05-10T12:00:00Z');
    expect(formatRelativeDate(null, now)).toBe('Not practiced yet');
    expect(formatRelativeDate('not-a-date', now)).toBe('Unknown date');
    expect(formatRelativeDate('2026-05-10T11:59:40Z', now)).toBe('Just now');
    expect(formatRelativeDate('2026-05-10T11:45:00Z', now)).toBe('15m ago');
    expect(formatRelativeDate('2026-05-10T09:00:00Z', now)).toBe('3h ago');
    expect(formatRelativeDate('2026-05-09T11:00:00Z', now)).toBe('Yesterday');
    expect(formatRelativeDate('2026-05-06T12:00:00Z', now)).toBe('4d ago');
    expect(formatRelativeDate('2026-04-26T12:00:00Z', now)).toBe('2w ago');
  });

  test('sorts topics across all sort modes without mutating input', () => {
    const original = sampleSummary.topics.map((t) => t.key);
    expect(sortMasteryTopics(sampleSummary.topics, 'needs_focus').map((t) => t.key)).toEqual([
      'reaction rates',
      'acids and bases',
      'periodic trends',
    ]);
    expect(sortMasteryTopics(sampleSummary.topics, 'highest').map((t) => t.key)).toEqual([
      'periodic trends',
      'acids and bases',
      'reaction rates',
    ]);
    expect(sortMasteryTopics(sampleSummary.topics, 'recent').map((t) => t.key)).toEqual([
      'acids and bases',
      'periodic trends',
      'reaction rates',
    ]);
    expect(sortMasteryTopics(sampleSummary.topics, 'name').map((t) => t.key)).toEqual([
      'acids and bases',
      'periodic trends',
      'reaction rates',
    ]);
    expect(sampleSummary.topics.map((t) => t.key)).toEqual(original);
  });

  test('filters summary by quiz source and recomputes aggregates', () => {
    expect(filterMasteryBySource(sampleSummary, 'all')).toBe(sampleSummary);

    const guided = filterMasteryBySource(sampleSummary, 'guide_me');
    expect(guided.topics.map((t) => t.key)).toEqual(['acids and bases', 'periodic trends']);
    expect(guided.overall.topics_count).toBe(2);
    expect(guided.overall.mastered_count).toBe(1);
    expect(guided.overall.attempts).toBe(2);
    expect(guided.overall.total_questions).toBe(8);
    expect(guided.overall.total_correct).toBe(7);
    expect(guided.overall.mastery).toBe(86);
    expect(guided.recent.map((r) => r.id)).toEqual(['r1', 'r2']);

    const emptyFiltered = filterMasteryBySource(EMPTY_MASTERY_SUMMARY, 'flashcard');
    expect(emptyFiltered.topics).toEqual([]);
    expect(emptyFiltered.overall.attempts).toBe(0);
  });

  test('picks preferred practice source by active filter or weakest breakdown', () => {
    const acidsAndBases: MasteryTopic = sampleSummary.topics[1];
    expect(preferredPracticeSource(acidsAndBases, 'all')).toBe('flashcard');
    expect(preferredPracticeSource(acidsAndBases, 'guide_me')).toBe('guide_me');
    expect(preferredPracticeSource({ ...acidsAndBases, sources: {} }, 'all')).toBeUndefined();
  });

  test('normalizes malformed or empty payloads safely', () => {
    expect(normalizeMasterySummary(null)).toEqual(EMPTY_MASTERY_SUMMARY);
    expect(normalizeMasterySummary([])).toEqual(EMPTY_MASTERY_SUMMARY);
    expect(normalizeMasterySummary('bad')).toEqual(EMPTY_MASTERY_SUMMARY);

    const normalized = normalizeMasterySummary(sampleSummary);
    expect(normalized.overall.topics_count).toBe(3);
    expect(normalized.topics).toHaveLength(3);
    expect(normalized.recent).toHaveLength(4);

    const unknown = normalizeMasterySummary({...sampleSummary, recent: [{...sampleSummary.recent[0], source: 'something_else'}]});
    expect(unknown.recent).toEqual([]);
  });
});
