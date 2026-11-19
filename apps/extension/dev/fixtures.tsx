/**
 * Every side-panel state, rendered side by side from static fixture data
 * (dev/fixtures.json, the same file scripts/smoke.mjs uses). Real components,
 * no chrome.* needed: Panel is a pure view. `npm run fixtures` to open.
 */
import { StrictMode, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import type { Bridge, CurrentProject, HistoryEntry, NoteProject, PageConsole, PageRequest, PanelState, Settings } from '@kalnote/shared/messages';
import '@/styles/theme.css';
import { applyTheme } from '@/lib/theme';
import { KALKI_PATH, KALKI_VIEWBOX } from '@/lib/kalki-logo';
import { Panel, type PanelActions, type PanelProps, type Tab } from '@/sidepanel/Panel';
import { HoverTips } from '@/components/common/HoverTips';
import { Splash } from '@/sidepanel/splash/Splash';
import type { BridgeState } from '@/components/common/BridgeStatus';
import fx from './fixtures.json';

const drafts = fx.drafts as PanelState['drafts'];
const history = fx.history as HistoryEntry[];
const bridges = fx.bridges as Bridge[];
const sameFolder = fx.sameFolderBridges as Bridge[];
const settings = fx.settings as Settings;
const projects = fx.projects as NoteProject[];
const current = fx.current as CurrentProject;
const project = (id: string) => projects.find((p) => p.id === id)!;
const NOW = Date.parse('2026-10-30T12:00:00Z');
const entry = (status: HistoryEntry['status']) => history.find((h) => h.status === status)!;
/** The Page tab's console + network for the fixture page. */
const pageFx = {
  log: { status: 'ok' as const, capture: true, console: fx.pageLog.console as PageConsole[], network: fx.pageLog.network as PageRequest[] },
  paused: false,
  preserve: false,
};
/** Two Claude sessions in the same folder and account (bridge 0.4: session id, branch, start). */
const twins: Bridge[] = [
  { ...bridges[0]!, version: '0.4.0', port: 8790, sessionId: 'sess-main-0001', branch: 'main', startedAt: '2026-10-30T09:05:00Z' },
  { ...bridges[0]!, version: '0.4.0', port: 8791, sessionId: 'sess-feat-0002', branch: 'feature/pricing', startedAt: '2026-10-30T10:42:00Z', channelConfirmed: false },
];
/** The page the "done" batch's notes are on, so Review can capture them. */
const charDham = { ...fx.page, url: 'https://example.com/packages/char-dham', title: 'Char Dham Yatra' };

// Grey placeholder "screenshots" so thumbnails render without IndexedDB.
const shot = (id: string) =>
  Promise.resolve(
    `data:image/svg+xml,${encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect width="80" height="80" fill="hsl(${(id.charCodeAt(id.length - 1) * 37) % 360} 40% 85%)"/><rect x="10" y="14" width="60" height="8" rx="2" fill="#1e201f" opacity=".5"/><rect x="10" y="30" width="44" height="6" rx="2" fill="#1e201f" opacity=".25"/></svg>`,
    )}`,
  );
const fixtureShots = new Set(drafts.filter((_, i) => i % 3 !== 2).map((d) => d.id));

const noop = () => {};

function Frame({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <figure style={{ margin: 0 }}>
      <figcaption style={{ font: '600 12px/1.4 system-ui', marginBottom: 6, color: 'var(--muted-foreground)' }}>
        {title}
        {note && <span style={{ fontWeight: 400 }}> · {note}</span>}
      </figcaption>
      {/* transform makes position:fixed children (splash, menus) stay inside the frame */}
      <div
        className='bg-background text-foreground'
        style={{ width: 360, height: 640, border: '1px solid var(--border)', borderRadius: 12, overflow: 'hidden', transform: 'translateZ(0)', position: 'relative' }}
      >
        {children}
      </div>
    </figure>
  );
}

type Variant = {
  title: string;
  note?: string;
  state?: Partial<PanelState> | null;
  tab?: Tab;
  bridgeState?: BridgeState;
  bridgesList?: Bridge[];
  active?: HistoryEntry | null;
  now?: number;
  /** Project the Notes tab shows (default: the current one). */
  viewProject?: string | null;
  extra?: Partial<PanelProps>;
};

function PanelFrame(v: Variant) {
  const [tab, setTab] = useState<Tab>(v.tab ?? 'notes');
  const list = v.bridgesList ?? bridges.slice(0, 1);
  const state: PanelState | null =
    v.state === null
      ? null
      : {
          drafts: drafts.map((d) => ({ ...d, hasShot: fixtureShots.has(d.id) })),
          history,
          settings,
          page: fx.page,
          mode: false,
          projects,
          current,
          ...v.state,
        };
  const bs = v.bridgeState ?? 'online';
  const shown = v.viewProject === undefined ? (state?.current.projectId ?? null) : v.viewProject;
  const actions = new Proxy({} as PanelActions, {
    get: (_t, key) => (key === 'onTabChange' ? setTab : (...args: unknown[]) => console.log('[fixture]', String(key), ...args)),
  });
  return (
    <Frame title={v.title} note={v.note}>
      <Panel
        state={state}
        tab={tab}
        bridgeState={bs}
        defaultBridgeState={bs === 'session_offline' ? 'online' : bs}
        bridges={bs === 'online' || bs === 'choose' || bs === 'session_offline' || bs === 'ambiguous' ? list : []}
        project={state?.projects.find((p) => p.id === shown) ?? null}
        target={bs === 'online' ? list[0]! : null}
        scanning={false}
        testing={false}
        testResult={null}
        active={v.active ?? null}
        now={v.now ?? NOW}
        loadShot={shot}
        actions={actions}
        {...v.extra}
      />
    </Frame>
  );
}

const VARIANTS: Variant[] = [
  { title: 'First run', note: 'no token → Settings', tab: 'settings', bridgeState: 'no_token', state: { drafts: [], history: [], settings: { ...settings, token: '' } } },
  { title: 'Loading', note: 'first GET_STATE in flight', state: null },
  { title: 'Empty', note: 'connected, no notes', state: { drafts: [], history: [] } },
  { title: 'Notes', note: 'two pages, grouped' },
  { title: 'Selection', note: 'This page filter + select-all banner', extra: { notesInit: { initialFilter: 'page', initialSelected: drafts.filter((d) => d.pageUrl === fx.page.url).map((d) => d.id) } } },
  { title: 'Bridge offline', note: 'Send blocked with reason', bridgeState: 'offline', extra: { notesInit: { initialSelected: drafts.slice(0, 2).map((d) => d.id) } } },
  { title: 'Bad token', bridgeState: 'bad_token', tab: 'settings' },
  { title: 'Sending', active: entry('sending') },
  { title: 'Delivered, waiting', note: '< 20 s', active: entry('accepted'), now: Date.parse(entry('accepted').submittedAt) + 5_000 },
  { title: 'Waiting, hook hint', note: '> 20 s without ack', active: entry('accepted'), now: Date.parse(entry('accepted').submittedAt) + 60_000 },
  { title: 'Attached to prompt', note: 'hook fallback', active: entry('injected') },
  { title: 'Claude acknowledged', active: entry('received') },
  { title: 'Done', note: 'with summary', active: entry('done') },
  { title: 'Send failed', active: entry('failed') },
  { title: 'History', note: 'every status', tab: 'history' },
  { title: 'History empty', tab: 'history', state: { history: [] } },
  { title: 'Settings', note: 'several sessions, none chosen', tab: 'settings', bridgeState: 'choose', bridgesList: bridges, state: { settings: { ...settings, targetCwd: null } } },
  {
    title: 'Settings',
    note: 'same folder, two accounts: work chosen',
    tab: 'settings',
    bridgesList: sameFolder,
    state: { settings: { ...settings, targetCwd: sameFolder[1]!.cwd, targetAccount: 'work' } },
    extra: { target: sameFolder[1]! },
  },
  {
    title: 'Settings',
    note: 'chosen session not running',
    tab: 'settings',
    bridgeState: 'session_offline',
    bridgesList: sameFolder,
    state: { settings: { ...settings, targetCwd: '/home/dev/clients/Nivrity/hrms', targetAccount: 'work' } },
  },
  { title: 'Settings', note: 'connected + test passed', tab: 'settings', extra: { testResult: { ok: true, message: `Connected to ${bridges[0]!.project} (${bridges[0]!.cwd}) on port 8790.` } } },
  { title: 'Settings', note: 'no session running', tab: 'settings', bridgeState: 'offline' },
  { title: 'Locked page', note: 'chrome:// tab', state: { page: fx.lockedPage } },
  { title: 'Annotating', note: 'mode on', state: { mode: true } },
  { title: 'Project with own session', note: 'Hero redesign → kalki-travel-web', viewProject: 'prj_fx_hero', bridgesList: bridges },
  { title: 'Own session not running', note: 'Send blocked', viewProject: 'prj_fx_hero', bridgeState: 'session_offline', bridgesList: bridges.slice(1), extra: { notesInit: { initialSelected: ['ann_fx011'] } } },
  { title: 'New site today', note: 'no project yet → suggested name', state: { current: { site: 'shop.example.org', projectId: null, suggestedName: 'shop.example.org · 30 Oct 2026' } } },
  { title: 'Older project', note: 'yesterday, empty', viewProject: 'prj_fx_yesterday' },
  { title: 'New project dialog', extra: { notesInit: { initialDialog: { kind: 'create', site: 'example.com', name: 'example.com · 30 Oct 2026 (2)' } } } },
  { title: 'Rename dialog', extra: { notesInit: { initialDialog: { kind: 'rename', project: project('prj_fx_hero') } } } },
  { title: 'Delete project dialog', note: 'has notes', extra: { notesInit: { initialDialog: { kind: 'delete', project: project('prj_fx_today'), count: 10 } } } },
  { title: 'Move to', note: 'notes selected → Move to menu in the header row', extra: { notesInit: { initialSelected: ['ann_fx001', 'ann_fx002'] } } },
  { title: 'Live mode', note: '⚡ on: notes go out on save', state: { drafts: [], settings: { ...settings, autoSend: true } } },
  {
    title: 'Two sessions, one folder',
    note: 'Send asks which (0.4)',
    bridgeState: 'ambiguous',
    bridgesList: twins,
    extra: { chooser: { sessions: [twins[1]!, twins[0]!], count: 2 } },
  },
  { title: 'Settings', note: 'two sessions in one folder: branch + start time', tab: 'settings', bridgeState: 'ambiguous', bridgesList: twins },
  { title: 'Page · Console', note: 'errors folded ×2, stack on click', tab: 'page', extra: { page: pageFx } },
  { title: 'Page · Network', note: 'a 500, a 404, one in flight', tab: 'page', extra: { page: pageFx, pageInit: { initialView: 'network' } } },
  { title: 'Page · request detail', note: 'secrets redacted until "Show values"', tab: 'page', extra: { page: pageFx, pageInit: { initialView: 'network', initialDetail: 7 } } },
  { title: 'Page · picked', note: 'an error + a request, note, Send', tab: 'page', extra: { page: pageFx, pageInit: { initialView: 'network', initialSelected: [3, 7] } } },
  {
    title: 'Review · console + network notes',
    note: 'checked against the page log',
    extra: { page: pageFx, review: { entry: history.find((h) => h.batchId === 'kn_fixture_logs')!, checks: {} } },
  },
  { title: 'Page · not recording yet', note: 'tab opened before KalNote', tab: 'page', extra: { page: { ...pageFx, log: { ...pageFx.log, status: 'no_recorder' } } } },
  { title: 'Edit conflict', note: 'saved in another window meanwhile', extra: { notice: 'This note changed in another window. Showing the latest; edit it again if needed.' } },
  {
    title: 'Review',
    note: 'just opened: capturing after crops',
    state: { page: charDham },
    extra: { review: { entry: history.find((h) => h.batchId === 'kn_fixture_done')!, checks: { ann_fx009: 'captured', ann_fx010: 'checking' } } },
  },
  {
    title: 'Review',
    note: 'one looks right, one sent back',
    state: { page: charDham },
    extra: { review: { entry: history.find((h) => h.batchId === 'kn_fixture_reviewed')!, checks: { ann_fx010: 'not_found' } } },
  },
  {
    title: 'Review',
    note: 'notes are on another page',
    extra: { review: { entry: history.find((h) => h.batchId === 'kn_fixture_done')!, checks: {} } },
  },
];

function SplashFrame() {
  const [run, setRun] = useState(0);
  return (
    <Frame title='Splash' note='every panel open'>
      <Splash key={run} preview />
      <button
        onClick={() => setRun((r) => r + 1)}
        style={{ position: 'absolute', bottom: 12, right: 12, zIndex: 200, font: '600 12px system-ui', padding: '6px 10px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--card)', color: 'var(--foreground)', cursor: 'pointer' }}
      >
        Replay
      </button>
    </Frame>
  );
}

/** Draws the extension icons from the logo path (forest tile, paper mark). */
function IconSheet() {
  const sizes = [16, 32, 48, 128];
  const draw = (canvas: HTMLCanvasElement | null, size: number) => {
    if (!canvas) return;
    const ctx = canvas.getContext('2d')!;
    const [vx, vy, vw, vh] = KALKI_VIEWBOX.split(' ').map(Number) as [number, number, number, number];
    ctx.clearRect(0, 0, size, size);
    ctx.fillStyle = '#1e201f';
    ctx.beginPath();
    ctx.roundRect(0, 0, size, size, size * 0.22);
    ctx.fill();
    const pad = size * 0.2;
    const s = (size - pad * 2) / vh;
    ctx.save();
    ctx.translate((size - vw * s) / 2 - vx * s, pad - vy * s);
    ctx.scale(s, s);
    ctx.fillStyle = '#fcfcfe';
    ctx.fill(new Path2D(KALKI_PATH), 'evenodd');
    ctx.restore();
  };
  return (
    <figure style={{ margin: 0 }}>
      <figcaption style={{ font: '600 12px/1.4 system-ui', marginBottom: 6, color: 'var(--muted-foreground)' }}>
        Icons · right-click → save into public/icons/
      </figcaption>
      <div style={{ display: 'flex', alignItems: 'end', gap: 16, padding: 16, border: '1px solid var(--border)', borderRadius: 12 }}>
        {sizes.map((size) => (
          <canvas key={size} width={size} height={size} ref={(c) => draw(c, size)} title={`icon${size}.png`} />
        ))}
      </div>
    </figure>
  );
}

function Fixtures() {
  const [dark, setDark] = useState(() => new URLSearchParams(location.search).has('dark'));
  return (
    <div className='bg-background text-foreground min-h-screen p-6'>
      <header style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 20 }}>
        <svg viewBox={KALKI_VIEWBOX} width={22} height={22} fill='currentColor'>
          <path d={KALKI_PATH} fillRule='evenodd' />
        </svg>
        <h1 style={{ font: '600 18px system-ui', margin: 0 }}>KalNote · UI fixtures</h1>
        <label style={{ marginLeft: 'auto', font: '13px system-ui', display: 'flex', gap: 6, alignItems: 'center' }}>
          <input
            type='checkbox'
            checked={dark}
            onChange={(e) => {
              setDark(e.target.checked);
              applyTheme(e.target.checked ? 'dark' : 'light');
            }}
          />
          Dark
        </label>
      </header>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, 362px)', gap: 24 }}>
        <SplashFrame />
        {VARIANTS.map((v, i) => (
          <PanelFrame key={i} {...v} />
        ))}
        <IconSheet />
      </div>
    </div>
  );
}

applyTheme(new URLSearchParams(location.search).has('dark') ? 'dark' : 'light');
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Fixtures />
    <HoverTips />
  </StrictMode>,
);
