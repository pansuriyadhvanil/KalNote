import { useEffect, useState } from 'react';
import type { NoteProject } from '@pagenote/shared/messages';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';

export type ProjectDialogState =
  | { kind: 'create'; site: string; name: string; /** Notes to move into it once made. */ moveIds?: string[] }
  | { kind: 'rename'; project: NoteProject }
  | { kind: 'delete'; project: NoteProject; count: number }
  | null;

/** `base`, or `base (2)`, `base (3)`… if a project already has that name. */
export function uniqueName(base: string, projects: NoteProject[]): string {
  const taken = new Set(projects.map((p) => p.name));
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base} (${i})`)) return `${base} (${i})`;
}

/** Create / rename (a name field) and delete (a confirmation) for projects. */
export function ProjectDialog({
  state,
  onClose,
  onCreate,
  onRename,
  onDelete,
}: {
  state: ProjectDialogState;
  onClose: () => void;
  onCreate: (site: string, name: string, moveIds?: string[]) => void;
  onRename: (id: string, name: string) => void;
  onDelete: (id: string) => void;
}) {
  const [name, setName] = useState('');
  useEffect(() => {
    if (state?.kind === 'create') setName(state.name);
    if (state?.kind === 'rename') setName(state.project.name);
  }, [state]);

  const submit = () => {
    const v = name.trim();
    if (!state || !v) return;
    if (state.kind === 'create') onCreate(state.site, v, state.moveIds);
    if (state.kind === 'rename') onRename(state.project.id, v);
    onClose();
  };

  return (
    <Dialog open={!!state} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className='max-w-[calc(100%-2rem)] sm:max-w-sm'>
        {state?.kind === 'delete' ? (
          <>
            <DialogHeader>
              <DialogTitle>Delete “{state.project.name}”?</DialogTitle>
              <DialogDescription>
                Its {state.count} unsent note{state.count === 1 ? '' : 's'} will be deleted too. Notes already sent stay in
                History.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant='outline' onClick={onClose}>
                Cancel
              </Button>
              <Button
                variant='destructive'
                onClick={() => {
                  onDelete(state.project.id);
                  onClose();
                }}
              >
                Delete project
              </Button>
            </DialogFooter>
          </>
        ) : (
          <form
            className='contents'
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
          >
            <DialogHeader>
              <DialogTitle>{state?.kind === 'rename' ? 'Rename project' : 'New project'}</DialogTitle>
              <DialogDescription>
                {state?.kind === 'create'
                  ? state.moveIds?.length
                    ? `The ${state.moveIds.length} selected note${state.moveIds.length === 1 ? '' : 's'} move into it.`
                    : `New notes on ${state.site} go into it until you pick another project.`
                  : 'The new name is shown here and sent to Claude with the notes.'}
              </DialogDescription>
            </DialogHeader>
            <Input
              autoFocus
              value={name}
              maxLength={200}
              aria-label='Project name'
              onChange={(e) => setName(e.target.value)}
              onFocus={(e) => e.target.select()}
            />
            {/* Create first in the DOM so Tab from the name reaches it before
                Cancel; the reversed layout keeps it shown in the usual spot. */}
            <DialogFooter className='flex-col sm:flex-row-reverse sm:justify-start'>
              <Button type='submit' disabled={!name.trim()}>
                {state?.kind === 'rename' ? 'Rename' : 'Create'}
              </Button>
              <Button type='button' variant='outline' onClick={onClose}>
                Cancel
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
