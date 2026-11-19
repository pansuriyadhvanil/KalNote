import { LockIcon, MousePointerClickIcon, SettingsIcon, SquareIcon, StickyNoteIcon } from 'lucide-react';
import type { NoteProject, PanelState, Settings } from '@pagenote/shared/messages';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { LogoMark } from '@/components/common/LogoMark';
import { ListSkeleton } from '@/components/common/ListSkeleton';
import { Kbd } from '@/components/common/primitives';
import type { ShotLoader } from '@/components/common/Thumbnail';
import { NotesTab, type NotesTabProps } from '@/features/notes/NotesTab';
import { SettingsTab } from '@/features/settings/SettingsTab';
import { cn } from '@/lib/utils';

export type Tab = 'notes' | 'settings';

export type PanelActions = {
  onTabChange: (tab: Tab) => void;
  onToggleMode: () => void;
  onFocus: (id: string) => void;
  onUpdate: (id: string, note: string) => void;
  onDelete: (ids: string[]) => void;
  onCopyDrafts: (ids: string[]) => Promise<void> | void;
  onSaveSettings: (patch: Partial<Settings>) => void;
  onOpenShortcuts: () => void;
  onSelectProject: (id: string) => void;
  onCreateProject: NotesTabProps['onCreateProject'];
  onRenameProject: (id: string, name: string) => void;
  onDeleteProject: (id: string) => void;
  onMoveDrafts: (ids: string[], projectId: string) => void;
};

export type PanelProps = {
  /** null while the first GET_STATE is in flight. */
  state: PanelState | null;
  tab: Tab;
  /** The project the Notes tab shows. */
  project: NoteProject | null;
  now?: number;
  loadShot: ShotLoader;
  actions: PanelActions;
  /** Dev fixtures only: preset Notes selection / filter. */
  notesInit?: Pick<NotesTabProps, 'initialSelected' | 'initialFilter' | 'initialDialog'>;
};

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

  return (
    <Tabs value={p.tab} onValueChange={(v) => a.onTabChange(v as Tab)} className='relative flex h-full flex-col gap-0'>
      <header className='bg-background sticky top-0 z-20 space-y-2 border-b px-3 pt-3 pb-2'>
        <div className='flex items-center justify-between gap-2'>
          <div className='flex min-w-0 items-center gap-2'>
            <span data-logo-target className='flex size-5 shrink-0'>
              <LogoMark className='size-5' />
            </span>
            <h1 className='truncate text-sm font-semibold tracking-tight'>PageNote</h1>
          </div>
        </div>

        {supported ? (
          <Button
            className={cn(
              'h-9 w-full justify-between px-3 text-sm',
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
          <TabsTrigger value='settings'>
            <SettingsIcon /> Settings
          </TabsTrigger>
        </TabsList>
      </header>

      <main className='min-h-0 flex-1 overflow-hidden'>
        {!state ? (
          <ListSkeleton />
        ) : (
          <>
            <TabsContent value='notes' className='h-full'>
              <NotesTab
                drafts={state.drafts}
                pageUrl={state.page.url}
                mode={mode}
                now={p.now}
                loadShot={p.loadShot}
                onToggleMode={a.onToggleMode}
                onFocus={a.onFocus}
                onUpdate={a.onUpdate}
                onDelete={a.onDelete}
                onCopy={a.onCopyDrafts}
                projects={state.projects}
                current={state.current}
                project={p.project}
                onSelectProject={a.onSelectProject}
                onCreateProject={a.onCreateProject}
                onRenameProject={a.onRenameProject}
                onDeleteProject={a.onDeleteProject}
                onMoveDrafts={a.onMoveDrafts}
                {...p.notesInit}
              />
            </TabsContent>
            <TabsContent value='settings' className='h-full overflow-y-auto'>
              <SettingsTab
                settings={state.settings}
                onSave={a.onSaveSettings}
                onOpenShortcuts={a.onOpenShortcuts}
              />
            </TabsContent>
          </>
        )}
      </main>
    </Tabs>
  );
}
