import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {errorMessage} from './errors';
import {Markdown} from './Blocks';
import {
  EMPTY_MASTERY_SUMMARY,
  QUIZ_SOURCES,
  filterMasteryBySource,
  formatPercent,
  formatRelativeDate,
  isQuizSource,
  normalizeMasterySummary,
  preferredPracticeSource,
  sortMasteryTopics,
  sourceLabel,
  type MasterySortKey,
  type MasterySummary,
  type QuizSource,
  type SourceBreakdown,
} from './mastery';
import {studyRequest, type StudyRequest} from './TutorBar';
import './study.css';
import './mastery.css';

export interface ProgressPageProps {
  onPracticeTopic: (topic: string, source?: QuizSource) => void;
  /** Changes when a card or quiz is finished, so the figures reload. */
  revision?: number;
  request?: StudyRequest;
  /** A summary that is already loaded; the page asks for a fresh one either way. */
  initial?: MasterySummary | null;
}

/** A topic or title on one line, with names like SN2 and formulas typeset as in answers. */
export const topicName = (topic: string) => <span className="study-topic"><Markdown text={topic} /></span>;

export default function ProgressPage({onPracticeTopic, revision = 0, request = studyRequest, initial = null}: ProgressPageProps) {
  const [summary, setSummary] = useState<MasterySummary | null>(initial);
  const [error, setError] = useState('');
  const [sourceFilter, setSourceFilter] = useState<QuizSource | 'all'>('all');
  const [sortBy, setSortBy] = useState<MasterySortKey>('needs_focus');
  const [confirmReset, setConfirmReset] = useState(false);
  const [resetting, setResetting] = useState(false);
  const latest = useRef(0);

  const load = useCallback(async () => {
    const id = ++latest.current;
    setError('');
    try {
      const result = await request('getMastery');
      if (id === latest.current) setSummary(normalizeMasterySummary(result));
    } catch (err) {
      if (id === latest.current) setError(errorMessage(err));
    }
  }, [request]);
  useEffect(() => {
    void load();
    return () => { latest.current++; };
  }, [load, revision]);

  const filtered = useMemo(() => filterMasteryBySource(summary ?? EMPTY_MASTERY_SUMMARY, sourceFilter), [summary, sourceFilter]);
  const topics = useMemo(() => sortMasteryTopics(filtered.topics, sortBy), [filtered.topics, sortBy]);
  const hasHistory = (summary?.overall.attempts ?? 0) > 0;

  const reset = async () => {
    setResetting(true);
    setError('');
    try {
      await request('clearMastery');
      latest.current++;
      setConfirmReset(false);
      setSummary(EMPTY_MASTERY_SUMMARY);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setResetting(false);
    }
  };

  const {overall} = filtered;
  return (
    <section className="progress-page" aria-label="Your progress">
      <header className="study-header">
        <h3>Your Progress</h3>
        {hasHistory && !confirmReset && (
          <button type="button" className="study-ghost" onClick={() => setConfirmReset(true)}>Reset</button>
        )}
      </header>

      {confirmReset && (
        <div className="progress-confirm" role="group" aria-label="Confirm reset">
          <p>Clear all of your progress? Your flashcards and quizzes stay. This cannot be undone.</p>
          <div className="study-actions">
            <button type="button" className="study-ghost" autoFocus disabled={resetting} onClick={() => setConfirmReset(false)}>Cancel</button>
            <button type="button" className="study-danger" disabled={resetting} onClick={() => void reset()}>
              {resetting ? 'Clearing…' : 'Clear Progress'}
            </button>
          </div>
        </div>
      )}

      {error && (
        <div className="study-load-error" role="alert">
          <p>{error}</p>
          <button type="button" className="study-ghost" onClick={() => void load()}>Try Again</button>
        </div>
      )}

      {!summary ? (
        !error && <p className="study-muted" role="status">Loading your progress…</p>
      ) : !hasHistory ? (
        <div className="study-empty">
          <i className="fas fa-chart-line" aria-hidden="true" />
          <h4>No Progress Yet</h4>
          <p>Review flashcards or finish a quiz or a Guide Me question, and ChemEZ shows how well you know each topic.</p>
          <button type="button" className="study-primary" onClick={() => onPracticeTopic('')}>Start Practicing</button>
        </div>
      ) : (
        <>
          <dl className="progress-stats">
            <div><dt>Mastery</dt><dd>{formatPercent(overall.mastery)}</dd><dd>{overall.tier_label}</dd></div>
            <div><dt>Topics</dt><dd>{overall.topics_count}</dd><dd>{overall.mastered_count} mastered</dd></div>
            <div><dt>Correct answers</dt><dd>{formatPercent(overall.accuracy)}</dd><dd>{overall.total_correct} of {overall.total_questions}</dd></div>
            <div><dt>Last practice</dt><dd>{formatRelativeDate(overall.last_practiced)}</dd></div>
          </dl>

          <div className="study-toolbar">
            <div className="study-pill-row" role="group" aria-label="Show results from">
              {(['all', ...QUIZ_SOURCES] as const).map((source) => (
                <button key={source} type="button" className="study-pill" aria-pressed={sourceFilter === source} onClick={() => setSourceFilter(source)}>
                  {source === 'all' ? 'All' : sourceLabel(source)}
                </button>
              ))}
            </div>
            <label className="progress-sort">
              Sort by
              <select value={sortBy} onChange={(event) => setSortBy(event.target.value as MasterySortKey)}>
                <option value="needs_focus">Needs work first</option>
                <option value="highest">Strongest first</option>
                <option value="recent">Latest first</option>
                <option value="name">Name</option>
              </select>
            </label>
          </div>

          {topics.length === 0 ? (
            <p className="study-muted">No results here yet.</p>
          ) : (
            <ul className="progress-topics" aria-label="Mastery by topic">
              {topics.map((topic) => {
                const sources = Object.entries(topic.sources).filter(
                  (entry): entry is [QuizSource, SourceBreakdown] => isQuizSource(entry[0]) && Boolean(entry[1]),
                );
                return (
                  <li key={topic.key} className="progress-topic">
                    <div className="progress-topic-top">
                      <h4>{topicName(topic.topic)}</h4>
                      <span className={`progress-tier tier-${topic.tier}`}>{topic.tier_label}</span>
                    </div>
                    <div className="progress-meter">
                      <div
                        className="study-progress-bar"
                        role="progressbar"
                        aria-label={`${topic.topic} mastery`}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={Math.round(topic.mastery)}
                      >
                        <div className={`study-progress-fill tier-${topic.tier}`} style={{width: `${topic.mastery}%`}} />
                      </div>
                      <span>{formatPercent(topic.mastery)}</span>
                    </div>
                    <p className="study-muted">
                      {topic.total_correct} of {topic.total_questions} correct
                      {sources.length > 1 && ` (${sources.map(([source, item]) => `${sourceLabel(source)} ${formatPercent(item.accuracy)}`).join(', ')})`}
                    </p>
                    <div className="progress-topic-foot">
                      <span className="study-muted">{formatRelativeDate(topic.last_practiced)}</span>
                      <button
                        type="button"
                        className="study-ghost"
                        aria-label={`Practice ${topic.topic}`}
                        onClick={() => onPracticeTopic(topic.topic, preferredPracticeSource(topic, sourceFilter))}
                      >
                        Practice
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          <p className="study-muted">Newer answers count more. A topic is rated once you have answered three questions.</p>

          {filtered.recent.length > 0 && (
            <div>
              <h4 className="study-section-label">Recent practice</h4>
              <ul className="progress-history">
                {filtered.recent.map((item) => (
                  <li key={item.id}>
                    <span className="study-tag">{sourceLabel(item.source)}</span>
                    <span className="progress-history-topic">{topicName(item.topic)}</span>
                    <span>{item.correct} of {item.total}</span>
                    <span className="study-muted">{formatRelativeDate(item.created)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </section>
  );
}
