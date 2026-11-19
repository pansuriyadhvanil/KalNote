import type { ReactNode } from 'react';
import { KeyboardIcon, MonitorIcon, MoonIcon, SunIcon } from 'lucide-react';
import type { Settings, ThemePref } from '@pagenote/shared/messages';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Kbd } from '@/components/common/primitives';
import { cn } from '@/lib/utils';

export type SettingsTabProps = {
  settings: Settings;
  onSave: (patch: Partial<Settings>) => void;
  onOpenShortcuts: () => void;
};

export function SettingsTab(p: SettingsTabProps) {
  return (
    <div className='space-y-5 p-3 pb-6'>
      <Section title='Capture'>
        <label className='flex items-center justify-between gap-3 rounded-lg border px-3 py-2.5'>
          <span>
            <span className='block text-sm font-medium'>Element screenshots</span>
            <span className='text-muted-foreground block text-xs'>Attach a cropped image of each annotated area.</span>
          </span>
          <Switch checked={p.settings.screenshots} onCheckedChange={(v) => p.onSave({ screenshots: !!v })} />
        </label>
      </Section>

      <Section title='Appearance'>
        <ThemeToggle value={p.settings.theme} onChange={(theme) => p.onSave({ theme })} />
      </Section>

      <Section title='Shortcut'>
        <div className='flex items-center justify-between gap-3 rounded-lg border px-3 py-2.5'>
          <span className='flex items-center gap-2 text-sm'>
            <KeyboardIcon className='text-muted-foreground size-4' /> Toggle annotate
          </span>
          <span className='flex items-center gap-1.5'>
            <Kbd>Alt</Kbd>
            <Kbd>Shift</Kbd>
            <Kbd>K</Kbd>
            <Button variant='link' size='xs' className='h-auto px-1' onClick={p.onOpenShortcuts}>
              Change
            </Button>
          </span>
        </div>
      </Section>
    </div>
  );
}

function Section({ title, hint, action, children }: { title: string; hint?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className='space-y-2'>
      <div className='flex items-end justify-between gap-2'>
        <div>
          <h2 className='text-sm font-semibold tracking-tight'>{title}</h2>
          {hint && <p className='text-muted-foreground mt-0.5 text-xs leading-relaxed'>{hint}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

const THEMES: { value: ThemePref; label: string; icon: typeof SunIcon }[] = [
  { value: 'light', label: 'Light', icon: SunIcon },
  { value: 'dark', label: 'Dark', icon: MoonIcon },
  { value: 'system', label: 'System', icon: MonitorIcon },
];

function ThemeToggle({ value, onChange }: { value: ThemePref; onChange: (v: ThemePref) => void }) {
  return (
    <div role='radiogroup' aria-label='Theme' className='bg-muted grid h-9 grid-cols-3 rounded-lg p-[3px]'>
      {THEMES.map(({ value: v, label, icon: Icon }) => (
        <button
          key={v}
          type='button'
          role='radio'
          aria-checked={value === v}
          onClick={() => onChange(v)}
          className={cn(
            'text-muted-foreground hover:text-foreground inline-flex items-center justify-center gap-1.5 rounded-md text-xs font-medium transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/50',
            value === v && 'bg-background text-foreground shadow-sm dark:bg-input/40',
          )}
        >
          <Icon className='size-3.5' /> {label}
        </button>
      ))}
    </div>
  );
}
