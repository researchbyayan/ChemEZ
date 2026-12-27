import {lazy, Suspense, useCallback, useEffect, useRef, useState, type KeyboardEvent} from 'react';
import {Dialog} from './Dialog';
import {RenderBoundary} from './RenderBoundary';
import type {Level} from './levels';
import ProgressPage from './ProgressPage';
import {ReviewScreen, type ReviewMode, type ReviewSection} from './ReviewScreen';
import {GuideMePanel} from './TutorBar';
import type {QuizSource} from './mastery';
import './study.css';

const NamingQuiz = lazy(() => import('./NamingQuiz'));
export type StudySection = ReviewSection | 'naming';
export type StudyTab = 'practice' | 'guide' | 'progress';

export interface StudyWindowProps {
  tab: StudyTab;
  onTab(tab: StudyTab): void;
  mode: ReviewMode;
  topic: string;
  section: StudySection;
  /** Changes whenever the window is opened afresh. */
  launchKey: number;
  conversationId: string | null;
  connected: boolean;
  /** A chat answer is still being written. */
  busy: boolean;
  level: string;
  onClose(): void;
  onConnect(): void;
}

const TABS = [['practice', 'Practice'], ['guide', 'Guide Me'], ['progress', 'Progress']] as const;
const SECTIONS = [['flashcards', 'Flashcards'], ['quizzes', 'Quizzes'], ['naming', 'Diagram Quiz']] as const;

const toLevel = (level: string): Level => (level === 'school' || level === 'graduate' ? level : 'undergraduate');

/** Where an arrow, Home or End key moves in a row of tabs, or null for any other key. */
export function tabForKey(key: string, index: number, count: number): number | null {
  if (key === 'ArrowRight') return (index + 1) % count;
  if (key === 'ArrowLeft') return (index - 1 + count) % count;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return null;
}

/** Where Practice opens for a topic picked in Progress. */
export function practiceTarget(source: QuizSource | undefined, topic: string, connected: boolean): {section: StudySection; mode: ReviewMode} {
  if (topic.startsWith('IUPAC naming')) return {section: 'naming', mode: 'review'};
  if (source !== 'quiz') return {section: 'flashcards', mode: 'review'};
  // Writing a new quiz needs an AI service; saved quizzes do not.
  return {section: 'quizzes', mode: topic && connected ? 'generate' : 'review'};
}

function Tabs<T extends string>({items, value, label, prefix, className, onSelect}: {
  items: readonly (readonly [T, string])[];
  value: T;
  label: string;
  prefix: string;
  className: string;
  onSelect: (value: T) => void;
}) {
  const icons: Record<string, string> = {practice: 'fa-layer-group', guide: 'fa-compass', progress: 'fa-chart-line'};
  const row = useRef<HTMLDivElement>(null);
  const onKeyDown = (event: KeyboardEvent) => {
    const next = tabForKey(event.key, items.findIndex(([id]) => id === value), items.length);
    if (next === null) return;
    event.preventDefault();
    onSelect(items[next][0]);
    (row.current?.children[next] as HTMLElement | undefined)?.focus();
  };
  return (
    <div ref={row} className={className} role="tablist" aria-label={label} onKeyDown={onKeyDown}>
      {items.map(([id, text]) => (
        <button
          key={id}
          type="button"
          role="tab"
          id={`${prefix}-tab-${id}`}
          aria-controls={`${prefix}-panel${prefix === 'study' ? `-${id}` : ''}`}
          aria-selected={value === id}
          tabIndex={value === id ? 0 : -1}
          onClick={() => onSelect(id)}
        >
          {prefix === 'study' && <i aria-hidden="true" className={`fas ${icons[id]}`} />}
          {text}
        </button>
      ))}
    </div>
  );
}

function StudyContent({tab, onTab, mode: openMode, topic: openTopic, section: openSection, conversationId, connected, busy, level, onConnect}: StudyWindowProps) {
  const [practice, setPractice] = useState({
    section: openSection === 'naming' ? null : openSection, mode: openMode,
    topic: openSection === 'naming' ? '' : openTopic, key: 0,
  });
  const [naming, setNaming] = useState(openSection === 'naming');
  const [namingTopic, setNamingTopic] = useState(openSection === 'naming' ? openTopic : undefined);
  const [namingKey, setNamingKey] = useState(0);
  const current = naming ? 'naming' : practice.section ?? 'flashcards';
  const [guide, setGuide] = useState({question: tab === 'guide' ? openTopic : '', key: 0});
  const [revision, setRevision] = useState(0);
  const resultsChanged = useCallback(() => setRevision((value) => value + 1), []);
  // A tab stays loaded once opened, so a quiz or question in progress survives a look at another tab.
  const [visited, setVisited] = useState<StudyTab[]>([tab]);
  if (!visited.includes(tab)) setVisited([...visited, tab]);

  const panel = (id: StudyTab) => ({
    id: `study-panel-${id}`,
    className: 'study-panel',
    role: 'tabpanel',
    'aria-labelledby': `study-tab-${id}`,
    hidden: tab !== id,
  });
  const opened = (id: StudyTab) => tab === id || visited.includes(id);

  return (
    <>
      <Tabs items={TABS} value={tab} label="Study" prefix="study" className="study-tabs" onSelect={onTab} />
      <div className="study-body">
        {TABS.map(([id]) => (
          <div key={id} {...panel(id)}>
            {opened(id) && (
              <RenderBoundary>
                {id === 'practice' && (
                  <>
                    <Tabs
                      items={SECTIONS}
                      value={current}
                      label="Practice with"
                      prefix="practice"
                      className="study-subtabs"
                      onSelect={(section) => {
                        setNaming(section === 'naming');
                        if (section === 'naming') setNamingTopic(namingTopic ?? '');
                        else setPractice((state) => ({...state, section}));
                      }}
                    />
                    <div id="practice-panel" role="tabpanel" aria-labelledby={`practice-tab-${current}`}>
                      {namingTopic !== undefined && (
                        <div hidden={!naming}>
                          <Suspense fallback={<p role="status">Loading quiz…</p>}>
                            <NamingQuiz key={namingKey} active={tab === 'practice' && naming}
                              initialTopic={namingTopic} onResultsChanged={resultsChanged} />
                          </Suspense>
                        </div>
                      )}
                      {practice.section && <div hidden={naming}>
                        <ReviewScreen
                          key={practice.key}
                          active={tab === 'practice' && !naming}
                          section={practice.section}
                          mode={practice.mode}
                          onMode={(mode) => setPractice((state) => ({...state, mode}))}
                          initialTopic={practice.topic}
                          conversationId={conversationId}
                          connected={connected}
                          chatBusy={busy}
                          level={toLevel(level)}
                          onConnect={onConnect}
                          onResultsChanged={resultsChanged}
                        />
                      </div>}
                    </div>
                  </>
                )}
                {id === 'guide' && (
                  <GuideMePanel
                    key={guide.key}
                    connected={connected}
                    onConnect={onConnect}
                    level={toLevel(level)}
                    conversationId={conversationId}
                    initialQuestion={guide.question}
                    onResultsChanged={resultsChanged}
                  />
                )}
                {id === 'progress' && (
                  <ProgressPage
                    revision={revision}
                    onPracticeTopic={(topic, source) => {
                      if (source === 'guide_me' && !topic.startsWith('IUPAC naming')) {
                        setGuide((state) => ({question: topic, key: state.key + 1}));
                        onTab('guide');
                        return;
                      }
                      const {section, mode} = practiceTarget(source, topic, connected);
                      setNaming(section === 'naming');
                      if (section === 'naming') {
                        // Practise the chosen topic, not a quiz left open from before.
                        setNamingTopic(topic);
                        setNamingKey((key) => key + 1);
                      }
                      else setPractice((state) => ({section, mode, topic, key: state.key + 1}));
                      onTab('practice');
                    }}
                  />
                )}
              </RenderBoundary>
            )}
          </div>
        ))}
      </div>
    </>
  );
}

export default function StudyWindow(props: StudyWindowProps) {
  const {launchKey, onClose} = props;
  const opener = useRef<Element | null>(typeof document === 'undefined' ? null : document.activeElement);

  // Start on the chosen tab instead of the close button, and hand focus back when the window goes away.
  useEffect(() => {
    document.querySelector<HTMLElement>('.study-tabs [aria-selected=true]')?.focus();
  }, [launchKey]);
  useEffect(() => () => {
    if (opener.current instanceof HTMLElement && opener.current.isConnected) opener.current.focus();
  }, []);

  return (
    <Dialog title="Study" className="study-window" onClose={onClose}>
      <StudyContent key={launchKey} {...props} />
    </Dialog>
  );
}
