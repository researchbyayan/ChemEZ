import {useCallback, useEffect, useRef, useState, type FormEvent} from 'react';
import {Markdown} from './Blocks';
import {errorMessage} from './errors';
import type {Level} from './levels';
import {
  MAX_WRONG_TRIES,
  classificationLabel,
  classificationTone,
  formatAttemptsLabel,
  formatScorePercent,
  formatStepLabel,
  getStepActionAvailability,
  stepProgressPercent,
  stripControlBlock,
  type TutorNavAction,
  type TutorSessionState,
  type TutorTurnResponse,
} from './tutor';
import './study.css';
import './tutor.css';

export type StudyRequest = <T = unknown>(command: string, payload?: unknown) => Promise<T>;

/** The study commands are not in the typed bridge, so they go through one cast here. */
export const studyRequest: StudyRequest = (command, payload) => {
  const bridge = window.chemez as unknown as {request?: StudyRequest} | undefined;
  if (!bridge?.request) return Promise.reject(new Error('Study is only available in the ChemEZ app.'));
  return bridge.request(command, payload);
};

/** Shown wherever an AI service is needed and none is connected. */
export function ConnectNotice({text, onConnect}: {text: string; onConnect: () => void}) {
  return (
    <div className="study-connect" role="status">
      <i className="fas fa-plug" aria-hidden="true" />
      <p>{text}</p>
      <button type="button" className="study-primary" onClick={onConnect}>Connect</button>
    </div>
  );
}

export interface TutorBarProps {
  session: TutorSessionState;
  busy?: boolean;
  onAction: (action: TutorNavAction) => void;
}

/** Which step the learner is on, how the last answer went, and the step controls. */
export function TutorBar({session, busy = false, onAction}: TutorBarProps) {
  const currentStep = session.steps[session.step - 1];
  const stepLabel = formatStepLabel(session.step, session.total_steps);
  const progress = stepProgressPercent(session.step, session.total_steps, session.state);
  const maxTries = session.max_wrong_tries || MAX_WRONG_TRIES;
  const isCompleted = session.state === 'completed';
  const isRevealed = session.state === 'revealed' || Boolean(currentStep?.revealed);
  const available = getStepActionAvailability(session, busy);
  const control = session.control;
  const showResult = control && control.action !== 'plan' && control.action !== 'go_back';

  return (
    <section className="tutor-bar" aria-label="Step progress">
      <div className="tutor-bar-top">
        <div className="tutor-bar-heading">
          <span className="tutor-step-badge">{stepLabel}</span>
          {currentStep?.title && <div className="tutor-step-title"><Markdown text={currentStep.title} /></div>}
          {showResult && (
            <span className={`tutor-class-pill tone-${classificationTone(control.class)}`}>
              {classificationLabel(control.class)}
            </span>
          )}
        </div>
        <span className="tutor-attempts" title={`The solution is shown after ${maxTries} wrong tries.`}>
          {isCompleted
            ? `Finished with ${formatScorePercent(session.score)}`
            : currentStep?.solved ? 'Solved' : formatAttemptsLabel(session.wrong_tries, maxTries, isRevealed)}
        </span>
      </div>

      <div
        className="study-progress-bar"
        role="progressbar"
        aria-valuenow={progress}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label="Steps finished"
        aria-valuetext={stepLabel}
      >
        <div className="study-progress-fill" style={{width: `${progress}%`}} />
      </div>

      <div className="tutor-bar-actions">
        <button type="button" className="study-ghost" disabled={!available.canGoBack} onClick={() => onAction('go_back')}>
          <i className="fas fa-arrow-left" aria-hidden="true" />
          Go Back
        </button>
        <button type="button" className="study-ghost" disabled={!available.canHint} onClick={() => onAction('hint')}>
          <i className="fas fa-lightbulb" aria-hidden="true" />
          Hint
        </button>
        <button type="button" className="study-ghost" disabled={!available.canShowSolution} onClick={() => onAction('show_solution')}>
          <i className="fas fa-eye" aria-hidden="true" />
          Show Solution
        </button>
        {available.canAdvance && (
          <button type="button" className="study-primary tutor-next" onClick={() => onAction('next')}>
            Next Step
            <i className="fas fa-arrow-right" aria-hidden="true" />
          </button>
        )}
      </div>
    </section>
  );
}

const STARTER_QUESTIONS = [
  'Why does SN2 invert the stereocentre?',
  'How do I find the pH of a buffer after adding acid?',
  'Balance the redox reaction of MnO₄⁻ with Fe²⁺ in acid',
  'Why does benzene undergo substitution instead of addition?',
];

export interface GuideMePanelProps {
  connected: boolean;
  onConnect: () => void;
  level?: Level;
  conversationId?: string | null;
  initialQuestion?: string;
  /** Called when a question is finished, so Progress reloads. */
  onResultsChanged?: () => void;
  request?: StudyRequest;
}

/** Guide Me: plans a question as steps, checks each answer and gives hints. */
export function GuideMePanel({
  connected,
  onConnect,
  level = 'undergraduate',
  conversationId = null,
  initialQuestion = '',
  onResultsChanged,
  request = studyRequest,
}: GuideMePanelProps) {
  const [question, setQuestion] = useState(initialQuestion);
  const [reply, setReply] = useState('');
  const [session, setSession] = useState<TutorSessionState | null>(null);
  const [recent, setRecent] = useState<TutorSessionState[]>([]);
  const [loadingRecent, setLoadingRecent] = useState(true);
  const [recentError, setRecentError] = useState('');
  const [pending, setPending] = useState<'start' | 'reply' | 'action' | null>(null);
  const [error, setError] = useState('');
  const transcript = useRef<HTMLDivElement>(null);
  const answerInput = useRef<HTMLInputElement>(null);
  const questionInput = useRef<HTMLTextAreaElement>(null);
  const nextFocus = useRef(false);
  const busy = pending !== null;

  const loadRecent = useCallback(() => {
    setLoadingRecent(true);
    setRecentError('');
    request<TutorSessionState[]>('tutorList')
      .then((items) => setRecent(Array.isArray(items) ? items : []))
      .catch((err) => setRecentError(errorMessage(err)))
      .finally(() => setLoadingRecent(false));
  }, [request]);
  useEffect(loadRecent, [loadRecent]);

  // Keep the newest message in view, and put the cursor where the learner types next.
  useEffect(() => {
    const log = transcript.current;
    if (log) log.scrollTop = log.scrollHeight;
  }, [session?.id, session?.turns.length, pending]);
  useEffect(() => {
    if (busy || !nextFocus.current) return;
    nextFocus.current = false;
    if (!session) questionInput.current?.focus();
    else if (answerInput.current) answerInput.current.focus();
    else transcript.current?.focus();
  }, [busy, session]);

  const run = async (kind: 'start' | 'reply' | 'action', command: string, payload: unknown) => {
    if (busy) return false;
    setPending(kind);
    setError('');
    try {
      const {session: next} = await request<TutorTurnResponse>(command, payload);
      nextFocus.current = true;
      setSession(next);
      if (next.state === 'completed') onResultsChanged?.();
      setRecent((items) => [next, ...items.filter((item) => item.id !== next.id)]);
      return true;
    } catch (err) {
      setError(errorMessage(err));
      return false;
    } finally {
      setPending(null);
    }
  };

  const start = async (text: string) => {
    const clean = text.trim();
    if (!clean || !connected) return;
    setQuestion(text);
    if (await run('start', 'tutorStart', {question: clean, conversation_id: conversationId, level})) {
      setQuestion('');
      setReply('');
    }
  };
  const sendReply = async (event: FormEvent) => {
    event.preventDefault();
    const text = reply.trim();
    if (!session || !text || !connected) return;
    if (await run('reply', 'tutorReply', {id: session.id, text})) setReply('');
  };
  const act = (action: TutorNavAction) => {
    if (session) void run('action', 'tutorAction', {id: session.id, action});
  };
  const open = (item: TutorSessionState | null) => {
    nextFocus.current = true;
    setSession(item);
    setReply('');
    setError('');
  };

  if (!session) {
    return (
      <div className="tutor-panel">
        <div className="tutor-panel-intro">
          <h3>Guide Me</h3>
          <p>
            Ask a chemistry question and work through it one step at a time. ChemEZ checks each answer, gives hints
            when you are stuck, and shows the solution after three wrong tries or when you ask.
          </p>
        </div>

        {!connected && <ConnectNotice text="Connect an AI service to start a new question." onConnect={onConnect} />}
        {error && <p className="notice error" role="alert">{error}</p>}

        <form className="tutor-start-form" onSubmit={(event) => { event.preventDefault(); void start(question); }}>
          <label htmlFor="tutor-question">Your question</label>
          <textarea
            id="tutor-question"
            ref={questionInput}
            value={question}
            onChange={(event) => setQuestion(event.target.value)}
            placeholder="For example: How do I work out the rate law from initial rates?"
            rows={3}
            maxLength={4000}
            readOnly={busy}
          />
          <div className="tutor-start-footer">
            <span role="status">{pending === 'start' ? 'Planning the steps…' : ''}</span>
            <button type="submit" className={connected ? "study-primary" : "study-ghost"} disabled={busy || !connected || !question.trim()}>
              {pending === 'start' && <i className="fas fa-spinner fa-spin" aria-hidden="true" />}
              Start
            </button>
          </div>
        </form>

        <div>
          <h4 className="study-section-label">Or try one of these</h4>
          <div className="study-pill-row">
            {STARTER_QUESTIONS.map((item) => (
              <button key={item} type="button" className="study-pill" disabled={busy || !connected} onClick={() => void start(item)}>
                <Markdown text={item} />
              </button>
            ))}
          </div>
        </div>

        {loadingRecent ? (
          <p className="study-muted" role="status">Loading your recent questions…</p>
        ) : recentError ? (
          <div className="study-load-error" role="alert">
            <p>Your recent questions could not be loaded. {recentError}</p>
            <button type="button" className="study-ghost" onClick={loadRecent}>Try Again</button>
          </div>
        ) : recent.length > 0 && (
          <div>
            <h4 className="study-section-label">Pick up where you left off</h4>
            <div className="tutor-recent-list">
              {recent.slice(0, 5).map((item) => (
                <button key={item.id} type="button" className="tutor-recent-item" disabled={busy} onClick={() => open(item)}>
                  <strong><Markdown text={item.question} /></strong>
                  <small>
                    {item.state === 'completed'
                      ? `Finished with ${formatScorePercent(item.score)}`
                      : formatStepLabel(item.step, item.total_steps)}
                  </small>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="tutor-panel is-session">
      <div className="tutor-session-header">
        <div className="tutor-session-question"><Markdown text={session.question} /></div>
        <button type="button" className="study-ghost" disabled={busy} onClick={() => open(null)}>
          <i className="fas fa-plus" aria-hidden="true" />
          New Question
        </button>
      </div>

      <TutorBar session={session} busy={busy} onAction={act} />
      {error && <p className="notice error" role="alert">{error}</p>}

      <div ref={transcript} className="tutor-transcript" role="log" aria-label="Your steps so far" aria-live="polite" tabIndex={0}>
        {session.turns.map((turn) => (
          <div key={turn.id} className={`tutor-turn is-${turn.role}`}>
            <span className="study-sr-only">{turn.role === 'user' ? 'You:' : 'Tutor:'}</span>
            <Markdown text={stripControlBlock(turn.text)} />
          </div>
        ))}
        {busy && <p className="study-muted">{pending === 'reply' ? 'Checking your answer…' : 'One moment…'}</p>}
      </div>

      {session.state === 'completed' ? (
        <div className="tutor-complete-card">
          <div>
            <strong>All steps finished: {formatScorePercent(session.score)}</strong>
            <div className="study-pill-row">
              {session.steps.map((step) => (
                <span key={step.index} className="study-tag">Step {step.index}: {formatScorePercent(step.score ?? 0)}</span>
              ))}
            </div>
          </div>
          <div className="study-actions">
            <button type="button" className="study-ghost" disabled={busy} onClick={() => act('reset')}>Start Over</button>
            <button type="button" className="study-primary" disabled={busy} onClick={() => open(null)}>Ask Another</button>
          </div>
        </div>
      ) : session.state === 'revealed' ? (
        <p className="study-muted">Read the solution, then choose Next Step.</p>
      ) : session.steps[session.step - 1]?.solved ? (
        <p className="study-muted">You solved this step. Choose Next Step to go on.</p>
      ) : !connected ? (
        <ConnectNotice text="Connect an AI service to have your answers checked. Hints and solutions still work." onConnect={onConnect} />
      ) : (
        <form className="tutor-reply-form" onSubmit={(event) => void sendReply(event)}>
          <input
            ref={answerInput}
            type="text"
            aria-label="Your answer for this step"
            value={reply}
            onChange={(event) => setReply(event.target.value)}
            placeholder="For example, pH = 3"
            maxLength={4000}
            readOnly={busy}
          />
          <button type="submit" className="study-primary" disabled={busy || !reply.trim()}>Check</button>
        </form>
      )}
    </div>
  );
}
