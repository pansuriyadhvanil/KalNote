import { HistoryIcon, LockIcon, MousePointerClickIcon, SettingsIcon, SquareIcon, StickyNoteIcon, TriangleAlertIcon, ZapIcon } from 'lucide-react';
import {
  sessionLabel,
  type Bridge,
  type HistoryEntry,
  type HistoryStatus,
  type NoteProject,
  type PanelState,
  type Settings,
} from '@kalnote/shared/messages';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { BridgeStatus, type BridgeState } from '@/components/common/BridgeStatus';
import { KalkiMark } from '@/components/common/KalkiMark';
import { ListSkeleton } from '@/components/common/ListSkeleton';
import { SessionChooser } from '@/components/common/SessionChooser';
import { Kbd } from '@/components/common/primitives';
import type { ShotLoader } from '@/components/common/Thumbnail';
import { NotesTab, type NotesTabProps } from '@/features/notes/NotesTab';
import { HistoryTab } from '@/features/history/HistoryTab';
import { ReviewView, type CheckState, type ReviewViewProps } from '@/features/review/ReviewView';
import { SettingsTab, type TestResult } from '@/features/settings/SettingsTab';
import { cn } from '@/lib/utils';

export type Tab = 'notes' | 'history' | 'settings';

export type PanelActions = {
  onTabChange: (tab: Tab) => void;
  onToggleMode: () => void;
  onFocus: (id: string) => void;
  /** `rev`: the note's version when editing began (a newer one there is a conflict). */
  onUpdate: (id: string, note: string, rev?: number) => void;
  onDelete: (ids: string[]) => void;
  onSend: (ids: string[]) => void;
  onCopyDrafts: (ids: string[]) => Promise<void> | void;
  onDismissActive: () => void;
  onRetry: (batchId: string) => void;
  onCopy: (batchId: string) => void;
  onResend: (batchId: string) => void;
  onDeleteHistory: (batchIds: string[]) => void;
  onSaveSettings: (patch: Partial<Settings>) => void;
  onRescan: () => void;
  onTest: () => void;
  onOpenShortcuts: () => void;
  onSelectProject: (id: string) => void;
  onCreateProject: NotesTabProps['onCreateProject'];
  onRenameProject: (id: string, name: string) => void;
  onDeleteProject: (id: string) => void;
  onMoveDrafts: (ids: string[], projectId: string) => void;
  onSetProjectTarget: (id: string, cwd: string | null, account: string | null, pinned?: string | null) => void;
  onReview: (batchId: string) => void;
  onCloseReview: () => void;
  onRecheck: ReviewViewProps['onRecheck'];
  onRecheckAll: ReviewViewProps['onRecheckAll'];
  onVerdict: ReviewViewProps['onVerdict'];
  onFollowUp: ReviewViewProps['onFollowUp'];
  onChooseSession: (sessionId: string, remember: boolean) => void;
  onCloseChooser: () => void;
  onDismissNotice: () => void;
};

export type PanelProps = {
  /** null while the first GET_STATE is in flight. */
  state: PanelState | null;
  tab: Tab;
  /** Connection for the shown project (its own session, or the default). */
  bridgeState: BridgeState;
  /** Connection for the Settings default session. */
  defaultBridgeState: BridgeState;
  bridges: Bridge[];
  /** The project the Notes tab shows. */
  project: NoteProject | null;
  /** The chosen session that isn't running (Send is blocked until it is). */
  missing?: MissingSession | null;
  target: Bridge | null;
  scanning: boolean;
  testing: boolean;
  testResult: TestResult;
  active: HistoryEntry | null;
  now?: number;
  loadShot: ShotLoader;
  /** The finished batch being reviewed (shown instead of the tabs), or null. */
  review?: { entry: HistoryEntry; checks: Record<string, CheckState> } | null;
  /** A one-line message above the content (an edit lost to another window…). */
  notice?: string | null;
  /** Several Claude sessions match where notes go: which one (open while set). */
  chooser?: { sessions: Bridge[]; count: number } | null;
  actions: PanelActions;
  /** Dev fixtures only: preset Notes selection / filter. */
  notesInit?: Pick<NotesTabProps, 'initialSelected' | 'initialFilter' | 'initialDialog'>;
};

const BLOCKED: Record<Exclude<BridgeState, 'session_offline'>, string | null> = {
  online: null,
  scanning: 'Looking for Claude Code…',
  offline: 'Claude Code isn’t running with KalNote. See Settings.',
  no_token: 'Add your bridge token in Settings to send.',
  bad_token: 'The bridge rejected your token. Check Settings.',
  choose: 'Choose which Claude Code session receives notes.',
  ambiguous: null, // Send asks which session
};

/** Delivery status of each follow-up a review sent, by the note it followed up. */
function followUpStatus(entry: HistoryEntry, history: HistoryEntry[]): Record<string, HistoryStatus> {
  const out: Record<string, HistoryStatus> = {};
  for (const [annId, batchId] of Object.entries(entry.followUps ?? {})) {
    const h = history.find((x) => x.batchId === batchId);
    if (h) out[annId] = h.status;
  }
  return out;
}

/** A chosen session that isn't running: a project's own one, or the Settings default. */
export type MissingSession = { cwd: string; account: string | null; from: 'project' | 'settings' };

function blockedReason(state: BridgeState, missing: MissingSession | null | undefined): string | null {
  if (state !== 'session_offline') return BLOCKED[state];
  const where = missing ? sessionLabel(missing.cwd, missing.account) : 'the chosen session';
  return `Claude Code isn’t running in ${where}. Start it there, or ${missing?.from === 'project' ? 'change where this project sends (⋯)' : 'pick another session in Settings'}.`;
}

/**
 * The whole side panel as a pure view: state in, callbacks out. App.tsx feeds
 * it from the service worker; dev/fixtures.tsx feeds it static fixture data.
 * Layout follows the Nivrity extension: sticky header, one scrolling body,
 * pinned bottom bar, footer.
 */
export function Panel(p: PanelProps) {
  const { state, actions: a } = p;
  const supported = state?.page.supported ?? true;
  const mode = !!state?.mode;
  const live = !!state?.settings.autoSend;

  return (
    <Tabs value={p.tab} onValueChange={(v) => a.onTabChange(v as Tab)} className='relative flex h-full flex-col gap-0'>
      <header className='bg-background sticky top-0 z-20 space-y-2 border-b px-3 pt-3 pb-2'>
        <div className='flex items-center justify-between gap-2'>
          <div className='flex min-w-0 items-center gap-2'>
            <span data-logo-target className='flex size-5 shrink-0'>
              <KalkiMark className='size-5' />
            </span>
            <h1 className='truncate text-sm font-semibold tracking-tight'>KalNote</h1>
          </div>
          {state ? (
            <BridgeStatus state={p.bridgeState} bridge={p.target} onClick={() => a.onTabChange('settings')} />
          ) : (
            <Skeleton className='h-4 w-24' />
          )}
        </div>

        {supported ? (
          <div className='flex gap-1.5'>
          <Button
            className={cn(
              'h-9 min-w-0 flex-1 justify-between px-3 text-sm',
              mode && 'bg-coral text-on-brand hover:bg-coral/85 focus-visible:ring-coral/50',
            )}
            variant={mode ? 'default' : 'outline'}
            disabled={!state}
            onClick={a.onToggleMode}
            aria-pressed={mode}
          >
            <span className='flex items-center gap-2'>
              {mode ? (
                <>
                  <span className='relative flex size-2'>
                    <span className='bg-on-brand absolute inline-flex size-full animate-ping rounded-full opacity-40' />
                    <span className='bg-on-brand relative inline-flex size-2 rounded-full' />
                  </span>
                  Annotating · click, select or Shift-drag
                </>
              ) : (
                <>
                  <MousePointerClickIcon /> Annotate this page
                </>
              )}
            </span>
            {mode ? (
              <SquareIcon className='size-3 fill-current' aria-label='Stop' />
            ) : (
              <Kbd className='bg-transparent'>Alt+Shift+K</Kbd>
            )}
          </Button>
          <Button
            variant='outline'
            size='icon'
            className={cn('size-9 shrink-0', live && 'bg-gold-soft border-gold text-foreground hover:bg-gold-soft/80')}
            disabled={!state}
            aria-pressed={live}
            aria-label='Live mode'
            title={live ? 'Live mode on: each note goes to Claude Code as soon as you save it. Click to turn off.' : 'Live mode: send each note as soon as you save it'}
            onClick={() => a.onSaveSettings({ autoSend: !live })}
          >
            <ZapIcon className={cn(live && 'fill-current')} />
          </Button>
          </div>
        ) : (
          <div className='bg-muted text-muted-foreground flex h-9 items-center gap-2 rounded-lg px-3 text-xs'>
            <LockIcon className='size-3.5 shrink-0' />
            <span className='truncate'>Chrome doesn’t allow annotating this page.</span>
          </div>
        )}

        <TabsList className='h-9 w-full'>
          <TabsTrigger value='notes'>
            <StickyNoteIcon /> Notes
            {!!state?.drafts.length && (
              <span className='bg-foreground/10 rounded px-1 text-[10px] tabular-nums'>{state.drafts.length}</span>
            )}
          </TabsTrigger>
          <TabsTrigger value='history'>
            <HistoryIcon /> History
          </TabsTrigger>
          <TabsTrigger value='settings'>
            <SettingsIcon /> Settings
          </TabsTrigger>
        </TabsList>
      </header>

      {p.notice && (
        <div role='status' className='bg-gold-soft flex items-start gap-2 border-b px-3 py-2 text-xs leading-relaxed'>
          <TriangleAlertIcon className='mt-0.5 size-3.5 shrink-0' />
          <span className='min-w-0 flex-1'>{p.notice}</span>
          <button type='button' className='font-medium underline underline-offset-2' onClick={a.onDismissNotice}>
            OK
          </button>
        </div>
      )}
      <SessionChooser
        open={!!p.chooser}
        sessions={p.chooser?.sessions ?? []}
        count={p.chooser?.count ?? 0}
        onChoose={a.onChooseSession}
        onClose={a.onCloseChooser}
      />

      <main className='min-h-0 flex-1 overflow-hidden'>
        {!state ? (
          <ListSkeleton />
        ) : p.review ? (
          <ReviewView
            entry={p.review.entry}
            checks={p.review.checks}
            pageUrl={state.page.url}
            loadShot={p.loadShot}
            followUpStatus={followUpStatus(p.review.entry, state.history)}
            onBack={a.onCloseReview}
            onRecheck={a.onRecheck}
            onRecheckAll={a.onRecheckAll}
            onVerdict={a.onVerdict}
            onFollowUp={a.onFollowUp}
            onShow={a.onFocus}
          />
        ) : (
          <>
            <TabsContent value='notes' className='h-full'>
              <NotesTab
                drafts={state.drafts}
                pageUrl={state.page.url}
                mode={mode}
                live={live}
                active={p.active}
                blockedReason={blockedReason(p.bridgeState, p.missing)}
                now={p.now}
                loadShot={p.loadShot}
                onToggleMode={a.onToggleMode}
                onFocus={a.onFocus}
                onUpdate={a.onUpdate}
                onDelete={a.onDelete}
                onSend={a.onSend}
                onCopy={a.onCopyDrafts}
                onDismissActive={a.onDismissActive}
                onRetry={a.onRetry}
                onReview={a.onReview}
                onOpenSettings={() => a.onTabChange('settings')}
                projects={state.projects}
                current={state.current}
                project={p.project}
                bridges={p.bridges}
                onSelectProject={a.onSelectProject}
                onCreateProject={a.onCreateProject}
                onRenameProject={a.onRenameProject}
                onDeleteProject={a.onDeleteProject}
                onMoveDrafts={a.onMoveDrafts}
                onSetProjectTarget={a.onSetProjectTarget}
                {...p.notesInit}
              />
            </TabsContent>
            <TabsContent value='history' className='h-full'>
              <HistoryTab
                history={state.history}
                now={p.now}
                onCopy={a.onCopy}
                onResend={a.onResend}
                onReview={a.onReview}
                onDelete={a.onDeleteHistory}
              />
            </TabsContent>
            <TabsContent value='settings' className='h-full overflow-y-auto'>
              <SettingsTab
                settings={state.settings}
                bridges={p.bridges}
                bridgeState={p.defaultBridgeState}
                scanning={p.scanning}
                testing={p.testing}
                testResult={p.testResult}
                onSave={a.onSaveSettings}
                onRescan={a.onRescan}
                onTest={a.onTest}
                onOpenShortcuts={a.onOpenShortcuts}
              />
            </TabsContent>
          </>
        )}
      </main>

      <footer className='text-muted-foreground border-t px-3 py-2 text-center text-[11px]'>
        Powered by{' '}
        <a
          href='https://www.kalkisolutions.com/?utm_source=kalnote&utm_medium=extension&utm_campaign=powered_by'
          target='_blank'
          rel='noreferrer'
          className='hover:text-foreground underline underline-offset-2'
        >
          Kalki Solutions
        </a>
      </footer>
    </Tabs>
  );
}
