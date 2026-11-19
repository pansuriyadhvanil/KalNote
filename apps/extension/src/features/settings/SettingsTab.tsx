import { useEffect, useState, type ReactNode } from 'react';
import {
  CheckIcon,
  CircleCheckIcon,
  CopyIcon,
  EyeIcon,
  EyeOffIcon,
  KeyboardIcon,
  MonitorIcon,
  MoonIcon,
  RefreshCwIcon,
  SunIcon,
  TriangleAlertIcon,
} from 'lucide-react';
import { sessionLabel, type Bridge, type Settings, type ThemePref } from '@kalnote/shared/messages';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Switch } from '@/components/ui/switch';
import { Kbd, LoadingButton } from '@/components/common/primitives';
import { LAUNCH_COMMAND } from '@/components/common/Notice';
import type { BridgeState } from '@/components/common/BridgeStatus';
import { AccountBadge, chosenSession, hasTwin, sessionKey, SessionMeta } from '@/components/common/ProjectPicker';
import { cn } from '@/lib/utils';

export type TestResult = { ok: boolean; message: string } | null;

export type SettingsTabProps = {
  settings: Settings;
  bridges: Bridge[];
  bridgeState: BridgeState;
  scanning: boolean;
  testing: boolean;
  testResult: TestResult;
  onSave: (patch: Partial<Settings>) => void;
  onRescan: () => void;
  onTest: () => void;
  onOpenShortcuts: () => void;
};

export function SettingsTab(p: SettingsTabProps) {
  return (
    <div className='space-y-5 p-3 pb-6'>
      <Section
        title='Default Claude Code session'
        hint='Each Claude Code session started with the KalNote channel shows up here. Projects send here unless one picks its own (Notes → ⋯ → Send notes to).'
        action={
          <Button variant='ghost' size='xs' onClick={p.onRescan} disabled={p.scanning}>
            <RefreshCwIcon className={cn(p.scanning && 'animate-spin')} /> Rescan
          </Button>
        }
      >
        <BridgeList {...p} />
      </Section>

      <Section title='Bridge token' hint='Shared secret between this browser and your Claude Code bridge.'>
        <TokenField {...p} />
      </Section>

      <Section title='Capture'>
        <div className='divide-y overflow-hidden rounded-lg border'>
          <SwitchRow
            title='Element screenshots'
            body='Attach a cropped image of each annotated area.'
            checked={p.settings.screenshots}
            onChange={(screenshots) => p.onSave({ screenshots })}
          />
          <SwitchRow
            title='Page errors'
            body='Attach console errors and failed requests from the last 2 minutes, so Claude sees the cause.'
            checked={p.settings.logs}
            onChange={(logs) => p.onSave({ logs })}
          />
          <SwitchRow
            title='Console & network'
            body='Record every console line and fetch/XHR request (with bodies) for the Page tab. Kept in the tab’s memory only. Off: only errors.'
            checked={p.settings.pageLog ?? true}
            onChange={(pageLog) => p.onSave({ pageLog })}
          />
        </div>
      </Section>

      <Section title='Sending'>
        <div className='overflow-hidden rounded-lg border'>
          <SwitchRow
            title='Live mode'
            body='Send each note to Claude Code as soon as you save it, without selecting it first.'
            checked={p.settings.autoSend}
            onChange={(autoSend) => p.onSave({ autoSend })}
          />
        </div>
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

function SwitchRow({ title, body, checked, onChange }: { title: string; body: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className='hover:bg-muted/40 flex cursor-pointer items-center justify-between gap-3 px-3 py-2.5'>
      <span>
        <span className='block text-sm font-medium'>{title}</span>
        <span className='text-muted-foreground block text-xs leading-relaxed'>{body}</span>
      </span>
      <Switch checked={checked} onCheckedChange={(v) => onChange(!!v)} />
    </label>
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

function CopyLine({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className='bg-muted flex items-start gap-1 rounded-md py-1.5 pr-1 pl-2'>
      <code className='min-w-0 flex-1 font-mono text-[10.5px] leading-relaxed break-all'>{text}</code>
      <Button
        variant='ghost'
        size='icon-xs'
        aria-label='Copy command'
        onClick={() => {
          void navigator.clipboard.writeText(text).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          });
        }}
      >
        {copied ? <CheckIcon /> : <CopyIcon />}
      </Button>
    </div>
  );
}

function BridgeList({ bridges, bridgeState, settings, onSave }: SettingsTabProps) {
  if (bridgeState === 'no_token') {
    return <p className='text-muted-foreground rounded-lg border border-dashed px-3 py-3 text-xs'>Add the bridge token below first.</p>;
  }
  if (bridgeState === 'bad_token') {
    return (
      <p className='text-destructive flex items-center gap-2 rounded-lg border border-dashed px-3 py-3 text-xs'>
        <TriangleAlertIcon className='size-3.5 shrink-0' /> A bridge is running but rejected the token.
      </p>
    );
  }
  if (bridges.length === 0) {
    return (
      <div className='space-y-2 rounded-lg border border-dashed px-3 py-3'>
        <p className='text-muted-foreground text-xs leading-relaxed'>
          No session found. In your project, run <code className='font-mono'>kalnote init</code> once, then start Claude Code
          with:
        </p>
        <CopyLine text={LAUNCH_COMMAND} />
      </div>
    );
  }

  // One row per running session (two can share a folder): the choice is saved as
  // folder + account, and exactly one row (the first match) shows it.
  const { one: chosen, several } = chosenSession(bridges, settings.targetCwd, settings.targetAccount, settings.pinnedSession);
  const value = chosen ? sessionKey(chosen) : !settings.targetCwd && bridges.length === 1 ? sessionKey(bridges[0]!) : '';
  return (
    <div className='space-y-2'>
      {settings.targetCwd && several && (
        <p className='text-muted-foreground rounded-lg border border-dashed px-3 py-2 text-xs leading-relaxed'>
          Several sessions run in <span className='text-foreground font-mono'>{sessionLabel(settings.targetCwd, settings.targetAccount)}</span>. Send asks
          which one, or pick one below to stick with it.
        </p>
      )}
      {settings.targetCwd && !chosen && !several && (
        <p className='text-muted-foreground flex items-start gap-2 rounded-lg border border-dashed px-3 py-2 text-xs'>
          <TriangleAlertIcon className='text-gold mt-0.5 size-3.5 shrink-0' />
          <span>
            The session you chose, <span className='text-foreground font-mono'>{sessionLabel(settings.targetCwd, settings.targetAccount)}</span>,
            isn’t running. Notes wait until it is, or pick another below.
          </span>
        </p>
      )}
    <RadioGroup
      value={value}
      onValueChange={(v) => {
        const b = bridges.find((x) => sessionKey(x) === v);
        // One of two sessions in the same folder: stick to that one.
        if (b) onSave({ targetCwd: b.cwd, targetAccount: b.account ?? 'default', pinnedSession: hasTwin(bridges, b) ? sessionKey(b) : null });
      }}
      className='gap-0 overflow-hidden rounded-lg border'
    >
      {bridges.map((b) => (
        <label
          key={sessionKey(b)}
          className='has-data-checked:bg-muted hover:bg-muted/50 flex min-w-0 cursor-pointer items-center gap-2.5 border-b px-3 py-2.5 last:border-0'
        >
          <RadioGroupItem value={sessionKey(b)} />
          <span className='min-w-0 flex-1'>
            <span className='flex items-center gap-1.5'>
              <span className='truncate font-mono text-xs font-medium'>{b.project}</span>
              <AccountBadge account={b.account} />
              <SessionMeta bridge={b} />
              {b.channelConfirmed && (
                <span className='bg-mint-soft text-foreground rounded px-1 text-[10px] font-medium'>channel confirmed</span>
              )}
            </span>
            <span className='text-muted-foreground block truncate font-mono text-[10px]' title={b.cwd}>
              {b.cwd}
            </span>
          </span>
          <span className='text-muted-foreground font-mono text-[10px]'>:{b.port}</span>
        </label>
      ))}
    </RadioGroup>
    </div>
  );
}

function TokenField({ settings, testing, testResult, onSave, onTest }: SettingsTabProps) {
  const [value, setValue] = useState(settings.token);
  const [show, setShow] = useState(false);
  useEffect(() => setValue(settings.token), [settings.token]);
  const dirty = value.trim() !== settings.token;

  return (
    <div className='space-y-2'>
      <Label htmlFor='kalnote-token' className='sr-only'>
        Bridge token
      </Label>
      <div className='relative'>
        <Input
          id='kalnote-token'
          type={show ? 'text' : 'password'}
          value={value}
          placeholder='Paste the token from `kalnote init`'
          autoComplete='off'
          spellCheck={false}
          className='pr-8 font-mono text-xs'
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && dirty && onSave({ token: value.trim() })}
        />
        <Button
          variant='ghost'
          size='icon-xs'
          className='absolute top-1/2 right-1 -translate-y-1/2'
          aria-label={show ? 'Hide token' : 'Show token'}
          onClick={() => setShow((s) => !s)}
        >
          {show ? <EyeOffIcon /> : <EyeIcon />}
        </Button>
      </div>
      <div className='flex items-center gap-2'>
        <Button size='sm' disabled={!dirty || !value.trim()} onClick={() => onSave({ token: value.trim() })}>
          Save
        </Button>
        <LoadingButton size='sm' variant='outline' loading={testing} disabled={!settings.token || dirty} onClick={onTest}>
          Test connection
        </LoadingButton>
      </div>
      {testResult && (
        <p className={cn('flex items-start gap-1.5 text-xs', testResult.ok ? 'text-foreground' : 'text-destructive')}>
          {testResult.ok ? (
            <CircleCheckIcon className='mt-px size-3.5 shrink-0' />
          ) : (
            <TriangleAlertIcon className='mt-px size-3.5 shrink-0' />
          )}
          {testResult.message}
        </p>
      )}
    </div>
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
