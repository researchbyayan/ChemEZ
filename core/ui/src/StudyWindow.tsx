import {useCallback, useEffect, useRef, useState, type KeyboardEvent} from 'react';
import {Dialog} from './Dialog';
import {RenderBoundary} from './RenderBoundary';
import type {Level} from './levels';
import ProgressPage from './ProgressPage';
import {ReviewScreen, type ReviewMode, type ReviewSection} from './ReviewScreen';
import {GuideMePanel} from './TutorBar';
import type {QuizSource} from './mastery';
import './study.css';

export type StudyTab = 'practice' | 'guide' | 'progress';

export interface StudyWindowProps {
  tab: StudyTab;
  onTab(tab: StudyTab): void;
  mode: ReviewMode;
  topic: string;
  section: ReviewSection;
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
const SECTIONS = [['flashcards', 'Flashcards'], ['quizzes', 'Quizzes']] as const;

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
export function practiceTarget(source: QuizSource | undefined, topic: string, connected: boolean): {section: ReviewSection; mode: ReviewMode} {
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
          {text}
        </button>
      ))}
    </div>
  );
}

function StudyContent({tab, onTab, mode: openMode, topic: openTopic, section: openSection, conversationId, connected, busy, level, onConnect}: StudyWindowProps) {
  const [practice, setPractice] = useState({section: openSection, mode: openMode, topic: openTopic, key: 0});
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
                      value={practice.section}
                      label="Practice with"
                      prefix="practice"
                      className="study-subtabs"
                      onSelect={(section) => setPractice((state) => ({...state, section}))}
                    />
                    <div id="practice-panel" role="tabpanel" aria-labelledby={`practice-tab-${practice.section}`}>
                      <ReviewScreen
                        key={practice.key}
                        active={tab === 'practice'}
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
                      if (source === 'guide_me') {
                        setGuide((state) => ({question: topic, key: state.key + 1}));
                        onTab('guide');
                        return;
                      }
                      setPractice((state) => ({...practiceTarget(source, topic, connected), topic, key: state.key + 1}));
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
