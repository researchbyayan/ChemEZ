import {useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent} from 'react';
import {Markdown} from './Blocks';
import {errorMessage} from './errors';
import type {Level} from './levels';
import type {Conversation} from './types';
import {
  REVIEW_RATINGS,
  computeQuizSummary,
  fsrsStateLabel,
  getDueCards,
  gradeMcqAnswer,
  isCardDue,
  nextDueTime,
  previewCardIntervals,
  scheduleCard,
  type Flashcard,
  type FlashcardListResponse,
  type QuestionGradeResult,
  type QuizCompletionResult,
  type QuizQuestion,
  type ReviewRating,
  type ShortAnswerQuestion,
  type StudyQuiz,
} from './fsrsSchedule';
import {topicName} from './ProgressPage';
import {ConnectNotice, studyRequest, type StudyRequest} from './TutorBar';
import './study.css';

export type ReviewMode = 'review' | 'generate';
export type ReviewSection = 'flashcards' | 'quizzes';
type SelfGrade = 'correct' | 'partial' | 'incorrect';

export interface ReviewScreenProps {
  /** False while another Study tab is in front, so the flashcard keys do nothing. */
  active?: boolean;
  section: ReviewSection;
  mode: ReviewMode;
  onMode: (mode: ReviewMode) => void;
  initialTopic?: string;
  conversationId?: string | null;
  connected: boolean;
  chatBusy?: boolean;
  level?: Level;
  onConnect: () => void;
  onResultsChanged?: () => void;
  request?: StudyRequest;
  /** Saved items that are already loaded; the screen asks for a fresh list either way. */
  initial?: {cards: Flashcard[]; quizzes: StudyQuiz[]};
}

const EXAMPLE_TOPICS = ['Periodic trends', 'Acids and buffers', 'SN1 and SN2 reactions', 'Chemical equilibrium', 'Redox and electrode potentials'];
const RATING_LABELS: Record<ReviewRating, string> = {again: 'Again', hard: 'Hard', good: 'Good', easy: 'Easy'};
const SELF_GRADES: [SelfGrade, string, number][] = [['correct', 'Got It', 1], ['partial', 'Partly', 0.5], ['incorrect', 'Missed It', 0]];
const LETTERS = 'ABCDEFGH';
const LONGEST_TIMER = 2 ** 31 - 1;

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;
const percent = (score: number) => `${Math.round(score * 100)}%`;
const tone = (grade: QuestionGradeResult) => (grade.grading_failed || (!grade.correct && grade.score >= 0.4) ? 'partial' : grade.correct ? 'correct' : 'wrong');

/** The learner's own rating of a short answer, used when the saved copy cannot be reached. */
export function selfGradeAnswer(question: ShortAnswerQuestion, answer: string, rating: SelfGrade): QuestionGradeResult {
  return {
    question_id: question.id,
    kind: 'short_answer',
    correct: rating === 'correct',
    score: SELF_GRADES.find(([id]) => id === rating)![2],
    answer,
    self_graded: true,
    feedback: 'You rated this answer yourself.',
    model_answer: question.model_answer,
    rubric: question.rubric,
  };
}

/** What completeQuiz expects: one entry per question, with unanswered ones scored 0. */
export function quizResults(questions: readonly QuizQuestion[], grades: Record<string, QuestionGradeResult>) {
  return questions.map(({id, kind}) => {
    const grade = grades[id];
    const result = {question_id: id, correct: grade?.correct ?? false, score: grade?.score ?? 0};
    return kind === 'mcq'
      ? {...result, ...(grade?.selected_index === undefined ? {} : {selected_index: grade.selected_index})}
      : {...result, answer: grade?.answer ?? ''};
  });
}

function DeleteButton({label, onDelete}: {label: string; onDelete: () => Promise<void>}) {
  const [armed, setArmed] = useState(false);
  const [deleting, setDeleting] = useState(false);
  if (!armed) {
    return (
      <button type="button" className="study-icon" aria-label={`Delete ${label}`} title="Delete" onClick={() => setArmed(true)}>
        <i className="fas fa-trash" aria-hidden="true" />
      </button>
    );
  }
  return (
    <span className="study-confirm" role="group" aria-label={`Delete ${label}?`}>
      <button type="button" className="study-ghost" autoFocus disabled={deleting} onClick={() => setArmed(false)}>Keep</button>
      <button
        type="button"
        className="study-danger"
        disabled={deleting}
        onClick={() => { setDeleting(true); void onDelete().finally(() => { setDeleting(false); setArmed(false); }); }}
      >
        Delete
      </button>
    </span>
  );
}

export function ReviewScreen({
  active = true,
  section,
  mode,
  onMode,
  initialTopic = '',
  conversationId = null,
  connected,
  chatBusy = false,
  level = 'undergraduate',
  onConnect,
  onResultsChanged,
  request = studyRequest,
  initial,
}: ReviewScreenProps) {
  const root = useRef<HTMLElement>(null);
  const cardBox = useRef<HTMLDivElement>(null);
  const ids = useId();

  const [loading, setLoading] = useState(!initial);
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [cards, setCards] = useState<Flashcard[]>(initial?.cards ?? []);
  const [topic, setTopic] = useState(initialTopic || 'all');
  const [deck, setDeck] = useState<'due' | 'all'>('due');
  const [flipped, setFlipped] = useState(false);
  const [showHint, setShowHint] = useState(false);
  const [rating, setRating] = useState(false);
  const [reviewed, setReviewed] = useState(0);
  const [clock, setClock] = useState(0);

  const [quizzes, setQuizzes] = useState<StudyQuiz[]>(initial?.quizzes ?? []);
  const [quiz, setQuiz] = useState<StudyQuiz | null>(null);
  const [index, setIndex] = useState(0);
  const [answer, setAnswer] = useState('');
  const [grades, setGrades] = useState<Record<string, QuestionGradeResult>>({});
  const [grading, setGrading] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const [summary, setSummary] = useState<QuizCompletionResult | null>(null);
  // Question ids repeat between quizzes, so a late grade is matched to the attempt it was asked in.
  const attempt = useRef(0);

  const [source, setSource] = useState<'topic' | 'chat'>(conversationId && !initialTopic ? 'chat' : 'topic');
  const [newTopic, setNewTopic] = useState(initialTopic.slice(0, 120));
  const [chats, setChats] = useState<Conversation[]>([]);
  const [chatId, setChatId] = useState(conversationId ?? '');
  const [counts, setCounts] = useState({flashcards: 6, quizzes: 5});
  const [types, setTypes] = useState<'mixed' | 'mcq' | 'short_answer'>('mixed');
  const [creating, setCreating] = useState<ReviewSection | null>(null);
  const [writing, setWriting] = useState(!connected);
  const [saving, setSaving] = useState(false);
  const [draft, setDraft] = useState({topic: initialTopic.slice(0, 120), front: '', back: '', hint: ''});

  // What is on screen now, for requests that finish after the learner has moved on.
  const view = useRef({section, mode, quiz});
  view.current = {section, mode, quiz};

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const [cardList, quizList] = await Promise.all([
        request<FlashcardListResponse>('listFlashcards', {}),
        request<{quizzes: StudyQuiz[]}>('listQuizzes'),
      ]);
      setCards(Array.isArray(cardList?.cards) ? cardList.cards : []);
      setQuizzes(Array.isArray(quizList?.quizzes) ? quizList.quizzes : []);
    } catch (err) {
      setLoadError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [request]);
  useEffect(() => { void load(); }, [load]);

  // Other chats are an extra choice; without the list, the open chat can still be used.
  useEffect(() => {
    if (mode !== 'generate') return;
    let current = true;
    request<Conversation[]>('listConversations')
      .then((items) => { if (current && Array.isArray(items)) setChats(items.filter((item) => !item.archived)); })
      .catch(() => {});
    return () => { current = false; };
  }, [mode, request]);

  const topics = useMemo(
    () => Array.from(new Set(cards.map((card) => card.topic).filter(Boolean))).sort((a, b) => a.localeCompare(b)),
    [cards],
  );
  const inTopic = useMemo(
    () => (topic === 'all' ? cards : cards.filter((card) => card.topic.toLowerCase() === topic.toLowerCase())),
    [cards, topic],
  );
  // `clock` moves on when the next card comes due.
  const due = useMemo(() => getDueCards(inTopic), [inTopic, clock]);
  const card = due[0] ?? null;
  const previews = useMemo(() => (card ? previewCardIntervals(card.fsrs) : null), [card]);

  // Bring a card back by itself when its short step (1 or 10 minutes) is over.
  useEffect(() => {
    const next = nextDueTime(inTopic);
    if (next === null) return;
    const timer = setTimeout(() => setClock((value) => value + 1), Math.min(next - Date.now() + 50, LONGEST_TIMER));
    return () => clearTimeout(timer);
  }, [inTopic, clock]);

  // Turning or rating a card removes the button that had focus; keep the keyboard on the card.
  useEffect(() => {
    if (!active || (!flipped && !reviewed) || root.current?.contains(document.activeElement)) return;
    (cardBox.current ?? root.current)?.focus();
  }, [active, flipped, reviewed]);

  const showCards = (nextTopic: string) => {
    setTopic(nextTopic);
    setFlipped(false);
    setShowHint(false);
  };

  const rate = useCallback(async (value: ReviewRating) => {
    if (!card || rating) return;
    setRating(true);
    setError('');
    try {
      const {state} = scheduleCard(card.fsrs, value, new Date());
      const saved = await request<{card?: Flashcard}>('reviewFlashcard', {id: card.id, rating: value, fsrs: state});
      const next = saved?.card ?? {...card, fsrs: state, due: state.due, reps: state.reps, lapses: state.lapses, state: state.state, last_review: state.last_review};
      setCards((items) => items.map((item) => (item.id === next.id ? next : item)));
      setFlipped(false);
      setShowHint(false);
      setReviewed((count) => count + 1);
      onResultsChanged?.();
    } catch (err) {
      setError(`Your rating was not saved. ${errorMessage(err)}`);
    } finally {
      setRating(false);
    }
  }, [card, onResultsChanged, rating, request]);

  useEffect(() => {
    if (!active || mode !== 'review' || section !== 'flashcards' || deck !== 'due' || !card) return;
    const onKey = (event: KeyboardEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (event.metaKey || event.ctrlKey || event.altKey || target?.closest('input,textarea,select')) return;
      if (event.key === ' ' && !target?.closest('button:not([role=tab][aria-selected=true]),a')) {
        event.preventDefault();
        setFlipped((value) => !value);
      } else if (flipped && !event.repeat) {
        const choice = REVIEW_RATINGS[Number(event.key) - 1];
        if (choice) {
          event.preventDefault();
          void rate(choice);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, card, deck, flipped, mode, rate, section]);

  const deleteCard = async (id: string) => {
    setError('');
    try {
      await request('deleteFlashcard', id);
      setCards((items) => items.filter((item) => item.id !== id));
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  const deleteQuiz = async (id: string) => {
    setError('');
    try {
      await request('deleteQuiz', id);
      setQuizzes((items) => items.filter((item) => item.id !== id));
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const startQuiz = (next: StudyQuiz | null) => {
    attempt.current++;
    setQuiz(next);
    setIndex(0);
    setAnswer('');
    setGrades({});
    setGrading(false);
    setSummary(null);
    setError('');
  };
  const question = quiz?.questions[index] ?? null;
  const grade = question ? grades[question.id] ?? null : null;

  const gradeWith = async (asked: QuizQuestion, payload: Record<string, unknown>, fallback: (reason: string) => QuestionGradeResult) => {
    if (!quiz || grading) return;
    const current = attempt.current;
    setGrading(true);
    setError('');
    let result: QuestionGradeResult;
    try {
      result = await request<QuestionGradeResult>('gradeQuizQuestion', {id: quiz.id, question_id: asked.id, ...payload});
    } catch (err) {
      result = fallback(errorMessage(err));
    }
    if (current !== attempt.current) return;
    setGrades((items) => ({...items, [asked.id]: result}));
    setGrading(false);
  };
  const choose = (choice: number) => {
    if (question?.kind !== 'mcq' || grade) return;
    void gradeWith(question, {selected_index: choice}, () => gradeMcqAnswer(question, choice));
  };
  const checkAnswer = (self?: SelfGrade) => {
    if (question?.kind !== 'short_answer') return;
    const text = answer.trim();
    if (!text) return;
    void gradeWith(question, {answer: text, ...(self ? {self_grade: self} : {})}, (reason) => (self
      ? selfGradeAnswer(question, text, self)
      : {
          question_id: question.id, kind: 'short_answer', correct: false, score: 0, answer: text, grading_failed: true, error: reason,
          feedback: '', model_answer: question.model_answer, rubric: question.rubric,
        }));
  };
  const goTo = (next: number) => {
    const target = quiz?.questions[next];
    if (!target) return;
    setIndex(next);
    setAnswer(grades[target.id]?.answer ?? '');
  };
  const finishQuiz = async () => {
    if (!quiz || finishing) return;
    const current = attempt.current;
    setFinishing(true);
    setError('');
    try {
      const result = await request<QuizCompletionResult>('completeQuiz', {id: quiz.id, results: quizResults(quiz.questions, grades)});
      setQuizzes((items) => items.map((item) => (item.id === quiz.id ? {...item, last_score: result.score, completed_at: new Date().toISOString()} : item)));
      if (current === attempt.current) setSummary(result);
      onResultsChanged?.();
    } catch (err) {
      setError(`Your score was not saved. ${errorMessage(err)}`);
    } finally {
      setFinishing(false);
    }
  };

  const create = async (event: FormEvent) => {
    event.preventDefault();
    if (creating || !connected) return;
    const kind = section;
    const wanted = newTopic.trim();
    const chat = source === 'chat' ? chatId : '';
    if (!wanted && !chat) {
      setError(source === 'chat' ? 'Choose a chat first.' : 'Enter a topic first.');
      return;
    }
    const payload = {topic: wanted || undefined, conversation_id: chat || undefined, count: counts[kind], level};
    setCreating(kind);
    setError('');
    setNotice('');
    try {
      if (kind === 'flashcards') {
        const result = await request<{topic: string; cards: Flashcard[]}>('generateFlashcards', payload);
        if (!result?.cards?.length) throw new Error('No flashcards came back. Try again, or change the topic.');
        setCards((items) => [...result.cards, ...items]);
        setNotice(`${plural(result.cards.length, 'flashcard')} added to ${result.topic}.`);
        if (view.current.section === kind && view.current.mode === 'generate') {
          showCards(result.cards[0].topic);
          setDeck('due');
          onMode('review');
        }
      } else {
        const result = await request<{quiz: StudyQuiz}>('generateQuiz', {...payload, question_types: types});
        if (!result?.quiz?.questions?.length) throw new Error('No questions came back. Try again, or change the topic.');
        setQuizzes((items) => [result.quiz, ...items]);
        if (view.current.section === kind && view.current.mode === 'generate') {
          startQuiz(result.quiz);
          onMode('review');
        } else setNotice(`Your quiz on ${result.quiz.topic} is ready.`);
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setCreating(null);
    }
  };

  const saveCard = async (event: FormEvent) => {
    event.preventDefault();
    const card = {topic: draft.topic.trim(), front: draft.front.trim(), back: draft.back.trim(), hint: draft.hint.trim()};
    if (saving || !card.topic || !card.front || !card.back) return;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const result = await request<{card: Flashcard}>('createFlashcard', card);
      setCards((items) => [result.card, ...items]);
      setDraft({topic: card.topic, front: '', back: '', hint: ''});
      setNotice('Card saved. Write another, or go back to review.');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const openCreate = () => {
    setError('');
    setNotice('');
    onMode('generate');
  };
  const isQuiz = section === 'quizzes';
  const running = isQuiz && mode === 'review' && quiz !== null;
  const hasItems = isQuiz ? quizzes.length > 0 : cards.length > 0;
  const answered = quiz ? quiz.questions.filter(({id}) => grades[id] && !grades[id].grading_failed) : [];
  const chatOptions = conversationId && !chats.some(({id}) => id === conversationId)
    ? [{id: conversationId, title: 'This chat', updated: ''}, ...chats]
    : chats;
  const waitForChat = source === 'chat' && chatBusy && chatId === conversationId;

  const deckView = () => (
    <>
      <div className="study-toolbar">
        <label className="study-topic-filter">
          Topic
          <select value={topics.find((item) => item.toLowerCase() === topic.toLowerCase()) ?? topic} onChange={(event) => showCards(event.target.value)}>
            <option value="all">All topics</option>
            {topic !== 'all' && !topics.some((item) => item.toLowerCase() === topic.toLowerCase()) && <option value={topic}>{topic}</option>}
            {topics.map((item) => <option key={item} value={item}>{item}</option>)}
          </select>
        </label>
        <div className="study-pill-row" role="group" aria-label="Which cards">
          <button type="button" className="study-pill" aria-pressed={deck === 'due'} onClick={() => setDeck('due')}>Due ({due.length})</button>
          <button type="button" className="study-pill" aria-pressed={deck === 'all'} onClick={() => setDeck('all')}>All ({inTopic.length})</button>
        </div>
      </div>

      {inTopic.length === 0 ? (
        <div className="study-empty">
          <h4>No Flashcards on This Topic</h4>
          <p>Choose another topic, or create cards for this one.</p>
        </div>
      ) : deck === 'all' ? (
        <ul className="study-list" aria-label="Flashcards">
          {inTopic.map((item) => (
            <li key={item.id}>
              <div className="study-list-main">
                <strong><Markdown text={item.front} /></strong>
                <Markdown text={item.back} />
                <div className="study-muted">
                  {topicName(item.topic)}, {fsrsStateLabel(item.state).toLowerCase()},{' '}
                  {isCardDue(item) ? 'due now' : `due ${new Date(item.due).toLocaleDateString()}`}
                </div>
              </div>
              <DeleteButton label="flashcard" onDelete={() => deleteCard(item.id)} />
            </li>
          ))}
        </ul>
      ) : card && previews ? (
        <>
          <div className="study-card-meta">
            <span className="study-tag">{topicName(card.topic)}</span>
            <span>{fsrsStateLabel(card.state)}</span>
            {reviewed > 0 && <span>{reviewed} reviewed</span>}
          </div>
          <div
            ref={cardBox}
            className="study-flashcard"
            role="group"
            aria-label="Flashcard"
            aria-live="polite"
            tabIndex={0}
            onClick={(event) => {
              if (!(event.target as Element).closest('a') && !window.getSelection()?.toString()) setFlipped((value) => !value);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && event.target === event.currentTarget) {
                event.preventDefault();
                setFlipped((value) => !value);
              }
            }}
          >
            <span className="study-side">Question</span>
            <Markdown text={card.front} />
            {!flipped && showHint && card.hint && <div className="study-hint"><Markdown text={`**Hint:** ${card.hint}`} /></div>}
            {flipped && (
              <div className="study-answer">
                <span className="study-side">Answer</span>
                <Markdown text={card.back} />
              </div>
            )}
          </div>
          {flipped ? (
            <div className="study-ratings" role="group" aria-label="How well did you remember it?">
              {REVIEW_RATINGS.map((value) => (
                <button key={value} type="button" className={`study-rate ${value}`} disabled={rating} onClick={() => void rate(value)}>
                  {RATING_LABELS[value]}
                  <small>{previews[value].intervalLabel}</small>
                </button>
              ))}
            </div>
          ) : (
            <div className="study-actions">
              {card.hint && !showHint && (
                <button type="button" className="study-ghost" onClick={() => { setShowHint(true); cardBox.current?.focus(); }}>
                  <i className="fas fa-lightbulb" aria-hidden="true" />
                  Hint
                </button>
              )}
              <button type="button" className="study-primary" onClick={() => setFlipped(true)}>Show Answer</button>
            </div>
          )}
          <p className="study-muted study-keys">{flipped ? 'Press 1 to 4 to rate the card.' : 'Press Space to turn the card.'}</p>
        </>
      ) : (
        <div className="study-empty">
          <i className="fas fa-check-circle" aria-hidden="true" />
          <h4>All Caught Up</h4>
          <p>
            {reviewed > 0 && `You reviewed ${plural(reviewed, 'card')}. `}
            Your cards come back here when it is time to see them again.
          </p>
        </div>
      )}
    </>
  );

  const quizList = () => (
    <ul className="study-list" aria-label="Quizzes">
      {quizzes.map((item) => (
        <li key={item.id}>
          <div className="study-list-main">
            <strong>{topicName(item.title)}</strong>
            <p className="study-muted">
              {plural(item.questions.length, 'question')}
              {typeof item.last_score === 'number' && `, last score ${percent(item.last_score)}`}
            </p>
          </div>
          <button type="button" className="study-ghost" aria-label={`${item.completed_at ? 'Retake' : 'Start'} ${item.title}`} onClick={() => startQuiz(item)}>
            {item.completed_at ? 'Retake' : 'Start'}
          </button>
          <DeleteButton label={item.title} onDelete={() => deleteQuiz(item.id)} />
        </li>
      ))}
    </ul>
  );

  const feedback = (asked: QuizQuestion, result: QuestionGradeResult) => (
    <div className={`study-feedback ${tone(result)}`} role="status">
      <strong>
        {result.grading_failed
          ? 'Rate this answer yourself'
          : `${result.correct ? 'Correct' : result.score >= 0.4 ? 'Partly right' : 'Not quite'}${asked.kind === 'short_answer' ? `, ${percent(result.score)}` : ''}`}
      </strong>
      {result.grading_failed
        ? <p>ChemEZ could not check this answer. Compare it with the model answer below.</p>
        : result.feedback && <Markdown text={result.feedback} />}
      {asked.kind === 'short_answer' && (
        <>
          <ul className="study-rubric">
            {(result.rubric_breakdown?.length
              ? result.rubric_breakdown
              : asked.rubric.map((criterion) => ({
                  criterion,
                  met: result.matched_criteria?.includes(criterion) ? true : result.missed_criteria?.includes(criterion) ? false : undefined,
                  note: '',
                }))
            ).map((item, key) => (
              <li key={key} className={item.met === undefined ? '' : item.met ? 'met' : 'missed'}>
                <i className={item.met === undefined ? 'far fa-circle' : item.met ? 'fas fa-check-circle' : 'fas fa-times-circle'} aria-hidden="true" />
                {item.met !== undefined && <span className="study-sr-only">{item.met ? 'Included:' : 'Missing:'}</span>}
                <Markdown text={item.note ? `${item.criterion}: ${item.note}` : item.criterion} />
              </li>
            ))}
          </ul>
          <Markdown text={`**Model answer:** ${asked.model_answer}`} />
          {result.grading_failed && (
            <div className="study-actions" role="group" aria-label="How close was your answer?">
              {SELF_GRADES.map(([id, label]) => (
                <button key={id} type="button" className="study-ghost" disabled={grading} onClick={() => checkAnswer(id)}>{label}</button>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );

  const quizSummary = (done: StudyQuiz, result: QuizCompletionResult) => (
    <>
      <p className="study-score" role="status">
        <strong>{percent(result.score)}</strong>
        <span>{result.correct} of {result.total} correct. Saved to your progress.</span>
      </p>
      <ol className="study-list" aria-label="Your answers">
        {done.questions.map((item) => {
          const got = grades[item.id];
          return (
            <li key={item.id}>
              <div className="study-list-main">
                <Markdown text={item.prompt} />
                <p className="study-muted">{got && !got.grading_failed ? percent(got.score) : 'Not answered'}</p>
              </div>
            </li>
          );
        })}
      </ol>
      <div className="study-actions">
        <button type="button" className="study-ghost" onClick={() => startQuiz(null)}>All Quizzes</button>
        <button type="button" className="study-primary" onClick={() => startQuiz(done)}>Retake</button>
      </div>
    </>
  );

  const quizRunner = (taking: StudyQuiz, asked: QuizQuestion) => {
    const total = taking.questions.length;
    const missing = total - answered.length;
    const locked = grade !== null && !grade.grading_failed;
    return (
      <>
        <p className="study-card-meta">
          <span>Question {index + 1} of {total}</span>
          <span>{answered.length > 0 && `Score so far ${computeQuizSummary(answered.map(({id}) => grades[id])).percent}%`}</span>
        </p>
        <div className="study-progress-bar" aria-hidden="true">
          <div className="study-progress-fill" style={{width: `${((index + 1) / total) * 100}%`}} />
        </div>
        <div className="study-prompt" id={`${ids}-prompt`}><Markdown text={asked.prompt} /></div>
        {asked.kind === 'mcq' ? (
          <div className="study-options" role="group" aria-labelledby={`${ids}-prompt`}>
            {asked.options.map((option, choice) => {
              const picked = grade?.selected_index === choice;
              const right = grade !== null && choice === asked.correct_index;
              return (
                <button
                  key={choice}
                  type="button"
                  className={`study-option ${right ? 'correct' : picked ? 'wrong' : ''}`}
                  aria-disabled={grade !== null || grading}
                  onClick={() => choose(choice)}
                >
                  <span className="study-letter">{LETTERS[choice] ?? choice + 1}</span>
                  <Markdown text={option} />
                  {(right || picked) && <span className="study-option-note">{right ? 'Correct answer' : 'Your answer'}</span>}
                </button>
              );
            })}
          </div>
        ) : (
          <>
            <label htmlFor={`${ids}-response`} className="study-muted">Answer in one to four sentences</label>
            <textarea id={`${ids}-response`}
              className="study-input"
              aria-labelledby={`${ids}-prompt`}
              rows={4}
              maxLength={4000}
              value={answer}
              readOnly={locked || grading}
              onChange={(event) => setAnswer(event.target.value)}
            />
            {!grade && (
              <div className="study-actions">
                <button type="button" className="study-primary" disabled={grading || !answer.trim()} onClick={() => checkAnswer()}>
                  {grading ? 'Checking…' : 'Check Answer'}
                </button>
              </div>
            )}
          </>
        )}
        {grade && feedback(asked, grade)}
        <div className="study-actions study-quiz-nav">
          <button type="button" className="study-ghost" disabled={index === 0 || grading} onClick={() => goTo(index - 1)}>Previous</button>
          {index < total - 1 ? (
            <button type="button" className={grade ? 'study-primary' : 'study-ghost'} disabled={grading} onClick={() => goTo(index + 1)}>
              {grade ? 'Next' : 'Skip'}
            </button>
          ) : (
            <button type="button" className={!grade && asked.kind === 'short_answer' ? 'study-ghost' : 'study-primary'} disabled={finishing || grading || answered.length === 0} onClick={() => void finishQuiz()}>
              {finishing ? 'Saving…' : 'Finish'}
            </button>
          )}
        </div>
        {index === total - 1 && answered.length > 0 && missing > 0 && (
          <p className="study-muted study-keys">{plural(missing, 'unanswered question')} will count as 0.</p>
        )}
      </>
    );
  };

  const createView = () => (
    <>
      {!connected && (
        <ConnectNotice
          text={isQuiz
            ? 'Connect an AI service to create a quiz. Quizzes you already have still work.'
            : 'Connect an AI service to have flashcards written for you. You can still write your own below.'}
          onConnect={onConnect}
        />
      )}
      {connected && (
        <form className="study-form" onSubmit={(event) => void create(event)}>
          <div className="study-pill-row" role="group" aria-label="Create from">
            <button type="button" className="study-pill" aria-pressed={source === 'topic'} onClick={() => setSource('topic')}>From a Topic</button>
            <button
              type="button"
              className="study-pill"
              aria-pressed={source === 'chat'}
              disabled={chatOptions.length === 0}
              onClick={() => { setSource('chat'); if (!chatId) setChatId(chatOptions[0].id); }}
            >
              From a Chat
            </button>
          </div>

          {source === 'topic' ? (
            <div className="study-field">
              <label htmlFor={`${ids}-topic`}>Topic</label>
              <input id={`${ids}-topic`} className="study-input" maxLength={120} placeholder="For example: Le Chatelier's principle" value={newTopic} onChange={(event) => setNewTopic(event.target.value)} />
              <div className="study-pill-row">
                {EXAMPLE_TOPICS.map((item) => <button key={item} type="button" className="study-pill" onClick={() => setNewTopic(item)}>{topicName(item)}</button>)}
              </div>
            </div>
          ) : (
            <div className="study-field-row">
              <div className="study-field">
                <label htmlFor={`${ids}-chat`}>Chat</label>
                <select id={`${ids}-chat`} value={chatId} onChange={(event) => setChatId(event.target.value)}>
                  {chatOptions.map((item) => <option key={item.id} value={item.id}>{item.id === conversationId && item.title !== 'This chat' ? `This chat: ${item.title}` : item.title}</option>)}
                </select>
              </div>
              <div className="study-field">
                <label htmlFor={`${ids}-label`}>Topic name (optional)</label>
                <input id={`${ids}-label`} className="study-input" maxLength={120} placeholder="Acids and bases" value={newTopic} onChange={(event) => setNewTopic(event.target.value)} />
              </div>
            </div>
          )}

          <div className="study-field-row">
            <div className="study-field">
              <label htmlFor={`${ids}-count`}>{isQuiz ? 'Questions' : 'Cards'}</label>
              <select id={`${ids}-count`} value={counts[section]} onChange={(event) => setCounts({...counts, [section]: Number(event.target.value)})}>
                {[3, 5, 6, 8, 10].map((count) => <option key={count} value={count}>{count}</option>)}
              </select>
            </div>
            {isQuiz && (
              <div className="study-field">
                <label htmlFor={`${ids}-types`}>Question type</label>
                <select id={`${ids}-types`} value={types} onChange={(event) => setTypes(event.target.value as typeof types)}>
                  <option value="mixed">Mixed</option>
                  <option value="mcq">Multiple choice</option>
                  <option value="short_answer">Short answer</option>
                </select>
              </div>
            )}
          </div>

          <div className="study-actions">
            {waitForChat && <span className="study-muted">This chat is still being answered. Try again when it finishes.</span>}
            <button type="submit" className="study-primary" disabled={creating !== null || waitForChat}>
              {creating && <i className="fas fa-spinner fa-spin" aria-hidden="true" />}
              {creating ? 'Creating…' : isQuiz ? 'Create Quiz' : 'Create Flashcards'}
            </button>
          </div>
        </form>
      )}

      {!isQuiz && (
        <div className="study-write">
          <button type="button" className="study-ghost" aria-expanded={writing} aria-controls={`${ids}-write`} onClick={() => setWriting(!writing)}>
            Write a Card Yourself
          </button>
          {writing && (
            <form id={`${ids}-write`} className="study-form" onSubmit={(event) => void saveCard(event)}>
              <div className="study-field-row">
                {([['topic', 'Topic', 120, 'For example: Bonding'], ['hint', 'Hint (optional)', 400, '']] as const).map(([field, label, max, placeholder]) => (
                  <div key={field} className="study-field">
                    <label htmlFor={`${ids}-${field}-own`}>{label}</label>
                    <input id={`${ids}-${field}-own`} className="study-input" required={field === 'topic'} maxLength={max} placeholder={placeholder} value={draft[field]} onChange={(event) => setDraft({...draft, [field]: event.target.value})} />
                  </div>
                ))}
              </div>
              {([['front', 'Question', 600, 'For example: What is the shape of NH₃?'], ['back', 'Answer', 1500, 'For example: Trigonal pyramidal']] as const).map(([field, label, max, placeholder]) => (
                <div key={field} className="study-field">
                  <label htmlFor={`${ids}-${field}-own`}>{label}</label>
                  <textarea id={`${ids}-${field}-own`} className="study-input" required rows={2} maxLength={max} placeholder={placeholder} value={draft[field]} onChange={(event) => setDraft({...draft, [field]: event.target.value})} />
                </div>
              ))}
              <div className="study-actions">
                <button type="submit" className={connected ? "study-ghost" : "study-primary"} disabled={saving || !draft.topic.trim() || !draft.front.trim() || !draft.back.trim()}>
                  {saving ? 'Saving…' : 'Save Card'}
                </button>
              </div>
            </form>
          )}
        </div>
      )}
    </>
  );

  const title = mode === 'generate'
    ? (isQuiz ? 'Create a Quiz' : 'Create Flashcards')
    : running ? topicName(quiz!.title) : isQuiz ? 'Quizzes' : 'Flashcards';

  return (
    <section ref={root} className="study-review" aria-label={isQuiz ? 'Quizzes' : 'Flashcards'} tabIndex={-1}>
      <header className="study-header">
        <h3>{title}</h3>
        {mode === 'generate' ? (
          <button type="button" className="study-ghost" onClick={() => { setError(''); onMode('review'); }}>Back</button>
        ) : running ? (
          !summary && <button type="button" className="study-ghost" onClick={() => startQuiz(null)}>Leave Quiz</button>
        ) : hasItems && (
          <button type="button" className="study-ghost" onClick={openCreate}>
            <i className="fas fa-plus" aria-hidden="true" />
            Create
          </button>
        )}
      </header>

      {error && <p className="notice error" role="alert">{error}</p>}
      <p className="study-notice" role="status">
        {creating
          ? `Creating your ${creating === 'quizzes' ? 'quiz' : 'flashcards'}. This can take a minute. You can close this window and find ${creating === 'quizzes' ? 'it' : 'them'} here later.`
          : notice}
      </p>

      {mode === 'generate' ? createView()
        : running ? (summary ? quizSummary(quiz!, summary) : question && quizRunner(quiz!, question))
        : hasItems ? (isQuiz ? quizList() : deckView())
        : loading ? <p className="study-muted" role="status">Loading your {section}…</p>
        : loadError ? (
          <div className="study-load-error" role="alert">
            <p>Your {section} could not be loaded. {loadError}</p>
            <button type="button" className="study-ghost" onClick={() => void load()}>Try Again</button>
          </div>
        ) : (
          <div className="study-empty">
            <i className={isQuiz ? 'fas fa-clipboard-check' : 'fas fa-layer-group'} aria-hidden="true" />
            <h4>{isQuiz ? 'No Quizzes Yet' : 'No Flashcards Yet'}</h4>
            <p>
              {isQuiz
                ? 'Create a quiz from a chemistry topic or one of your chats. ChemEZ marks your answers and explains them.'
                : 'Create flashcards from a chemistry topic or one of your chats, or write your own. Each card comes back when it is time to review it.'}
            </p>
            {isQuiz && !connected
              ? <ConnectNotice text="Creating a quiz needs an AI service." onConnect={onConnect} />
              : <button type="button" className="study-primary" onClick={openCreate}><i className="fas fa-plus" aria-hidden="true" />Create</button>}
          </div>
        )}
    </section>
  );
}

export default ReviewScreen;
