import {createElement, type ComponentProps} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {describe, expect, it} from 'vitest';
import StudyWindow, {practiceTarget, tabForKey} from './StudyWindow';
import ProgressPage from './ProgressPage';
import {ReviewScreen, quizResults, selfGradeAnswer} from './ReviewScreen';
import {GuideMePanel, TutorBar} from './TutorBar';
import {createNewFsrsState, gradeMcqAnswer, type Flashcard, type McqQuestion, type ShortAnswerQuestion} from './fsrsSchedule';
import {EMPTY_MASTERY_SUMMARY} from './mastery';
import type {TutorSessionState} from './tutor';

const noop = () => {};
const never = <T,>() => new Promise<T>(noop);
const due = '2020-01-01T00:00:00.000Z';
const card: Flashcard = {
  id: 'c1', topic: 'Bonding', front: 'What is the shape of NH3?', back: 'Trigonal pyramidal', hint: 'Count lone pairs', due,
  fsrs: {...createNewFsrsState(), due}, reps: 0, lapses: 0, state: 0, created: due, updated: due,
};
const mcq: McqQuestion = {id: 'q1', kind: 'mcq', prompt: 'Which is a strong acid?', options: ['HF', 'HCl', 'CH3COOH'], correct_index: 1};
const short: ShortAnswerQuestion = {id: 'q2', kind: 'short_answer', prompt: 'Why?', model_answer: 'It ionises fully.', rubric: ['Full ionisation']};

const windowHtml = (props: Partial<ComponentProps<typeof StudyWindow>>) => renderToStaticMarkup(createElement(StudyWindow, {
  tab: 'practice', onTab: noop, mode: 'review', topic: '', section: 'flashcards', launchKey: 1, conversationId: null,
  connected: true, busy: false, level: 'undergraduate', onClose: noop, onConnect: noop, ...props,
}));
const review = (props: Partial<ComponentProps<typeof ReviewScreen>>) => renderToStaticMarkup(createElement(ReviewScreen, {
  section: 'flashcards', mode: 'review', onMode: noop, connected: true, onConnect: noop, request: never, ...props,
}));
const selected = (html: string) => [...html.matchAll(/<button[^>]*aria-selected="true"[^>]*>(?:<i [^>]*><\/i>)?([^<]*)</g)].map((match) => match[1]);

describe('opening Study', () => {
  it('lands on the place the front page asked for', () => {
    expect(selected(windowHtml({section: 'flashcards'}))).toEqual(['Practice', 'Flashcards']);
    expect(selected(windowHtml({section: 'quizzes'}))).toEqual(['Practice', 'Quizzes']);
    expect(selected(windowHtml({section: 'naming'}))).toEqual(['Practice', 'IUPAC Quiz']);
    expect(selected(windowHtml({tab: 'guide'}))).toEqual(['Guide Me']);
    expect(selected(windowHtml({tab: 'progress'}))).toEqual(['Progress']);
  });
  it('welcomes a new learner with a way to start', () => {
    const empty = {cards: [], quizzes: []};
    for (const section of ['flashcards', 'quizzes'] as const) {
      const html = review({initial: empty, section});
      const title = section === 'quizzes' ? 'Quizzes' : 'Flashcards';
      expect(html).toContain(`<h3>${title}</h3>`);
      expect(html).toContain(`No ${title} Yet`);
      expect(html.match(/fa-plus[^>]*><\/i>Create<\/button>/g)).toHaveLength(1);
      expect(html.match(/Create<\/button>/g)).toHaveLength(1);
    }
    expect(renderToStaticMarkup(createElement(ProgressPage, {initial: EMPTY_MASTERY_SUMMARY, onPracticeTopic: noop, request: never}))).toContain('Start Practicing');
  });
  it('never offers a diagram or structure quiz', () => {
    const all = [windowHtml({}), windowHtml({section: 'quizzes', mode: 'generate'}), windowHtml({tab: 'guide'}), windowHtml({tab: 'progress'})].join('');
    expect(all).not.toMatch(/diagram|structure quiz|biolog|bioez/i);
  });
  it('moves between tabs with the arrow keys', () => {
    expect([tabForKey('ArrowRight', 2, 3), tabForKey('ArrowLeft', 0, 3), tabForKey('Home', 1, 3), tabForKey('End', 0, 3), tabForKey('a', 0, 3)]).toEqual([0, 2, 0, 2, null]);
  });
  it('opens a topic from Progress where it can be practiced', () => {
    expect(practiceTarget('quiz', 'IUPAC naming: alkanes', false)).toEqual({section: 'naming', mode: 'review'});
    expect(practiceTarget('flashcard', 'Buffers', true)).toEqual({section: 'flashcards', mode: 'review'});
    expect(practiceTarget('quiz', 'Buffers', true)).toEqual({section: 'quizzes', mode: 'generate'});
    expect(practiceTarget('quiz', 'Buffers', false)).toEqual({section: 'quizzes', mode: 'review'});
  });
});

describe('chemistry in Study', () => {
  // KaTeX keeps the source of each formula, which shows what was set as a subscript and what as a charge.
  const formulas = (html: string) => [...html.matchAll(/<annotation[^>]*>([^<]*)</g)].map((match) => match[1]);
  it('sets ion charges as superscripts and atom counts as subscripts', () => {
    const ions = {
      'Fe²⁺': 'Fe^{2+}', 'Fe³⁺': 'Fe^{3+}', 'Ca²⁺': 'Ca^{2+}', 'SO₄²⁻': 'SO4^{2-}', 'MnO₄⁻': 'MnO4^{-}', 'NH₄⁺': 'NH4^{+}', 'H₃O⁺': 'H3O^{+}',
      'MnO4-': 'MnO4^{-}', 'NH4+': 'NH4^{+}', 'H3O+': 'H3O^{+}',
    };
    for (const [ion, tex] of Object.entries(ions)) {
      const html = review({initial: {cards: [{...card, topic: 'Ions', front: `Name ${ion} now`}], quizzes: []}});
      expect(formulas(html), ion).toEqual([`\\ce{${tex}}`]);
    }
  });
  it('writes the example questions and topics correctly', () => {
    const guide = formulas(renderToStaticMarkup(createElement(GuideMePanel, {connected: true, onConnect: noop, request: never})));
    expect(guide).toEqual(['\\mathrm{S_{N}}', '\\ce{MnO4^{-}}', '\\ce{Fe^{2+}}']);
    expect(formulas(review({mode: 'generate'}))).toEqual(['\\mathrm{S_{N}}', '\\mathrm{S_{N}}']);
  });
});

describe('without an AI service', () => {
  it('still reviews saved cards, with formulas typeset', () => {
    const html = review({connected: false, initial: {cards: [card], quizzes: []}});
    expect(html).toContain('Show Answer');
    expect(html).toContain('katex');
    expect(html).not.toContain('Connect</button>');
  });
  it('offers Connect where a service is needed, and own cards still work', () => {
    const cards = review({connected: false, mode: 'generate'});
    expect(cards).toContain('Connect</button>');
    expect(cards).toContain('Save Card');
    expect(review({connected: false, mode: 'generate', section: 'quizzes'})).toContain('Connect</button>');
    expect(renderToStaticMarkup(createElement(GuideMePanel, {connected: false, onConnect: noop, request: never}))).toContain('Connect</button>');
  });
});

it('waits for the open chat to finish before using it', () => {
  const chat = {mode: 'generate' as const, conversationId: 'chat-1'};
  expect(review({...chat, chatBusy: true})).toContain('still being answered');
  expect(review({...chat, chatBusy: false})).not.toContain('still being answered');
});

it('sends one result per question and scores unanswered ones 0', () => {
  const grades = {q1: gradeMcqAnswer(mcq, 1)};
  expect(quizResults([mcq, short], grades)).toEqual([
    {question_id: 'q1', correct: true, score: 1, selected_index: 1},
    {question_id: 'q2', correct: false, score: 0, answer: ''},
  ]);
  expect(selfGradeAnswer(short, 'It splits up', 'partial')).toMatchObject({correct: false, score: 0.5, self_graded: true, answer: 'It splits up'});
});

it('shows the step, tries and Next Step once a solution is shown', () => {
  const step = {index: 1, title: 'Set up Ka', question: '', wrong_tries: 3, max_wrong_tries: 3, hints_used: 0, hints_available: 1, solved: false, revealed: true, score: 0, answer: 'x'};
  const session: TutorSessionState = {
    id: 's', conversation_id: null, question: 'pH?', topic: 'Acids', level: 'undergraduate', step: 1, total_steps: 2, state: 'revealed', wrong_tries: 3,
    max_wrong_tries: 3, hints_used: 0, can_go_back: false, can_advance: true, score: 0, steps: [step, {...step, index: 2, revealed: false}], turns: [], control: null, created: due, updated: due,
  };
  const html = renderToStaticMarkup(createElement(TutorBar, {session, onAction: noop}));
  expect(html).toContain('Step 1 of 2');
  expect(html).toContain('Solution shown');
  expect(html).toContain('Next Step');
});
