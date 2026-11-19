import {
  autoProjectName,
  KEYS,
  localDay,
  pickCurrent,
  siteOf,
  type CurrentProject,
  type NoteProject,
} from '@kalnote/shared/messages';
import { getCurrentMap, getDrafts, getProjects, mutate, putDrafts, putProjects, setCurrentMap } from './state';

/** KalNote projects: one automatic project per site per day, plus any the
 *  user creates. Each tab can file into its own project; a tab that hasn't
 *  picked one uses the site's (last picked, or today's automatic one).
 *  Functions marked "inside mutate" must run in a `mutate()` callback (the
 *  chain isn't re-entrant). */

export function makeProject(site: string, name: string, auto: boolean, day = localDay()): NoteProject {
  return {
    id: `prj_${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`,
    site,
    name: name.trim().slice(0, 200) || autoProjectName(site, day),
    day,
    auto,
    targetCwd: null,
    createdAt: new Date().toISOString(),
  };
}

async function tabPick(tabId: number | null | undefined): Promise<string | null> {
  if (tabId == null) return null;
  const k = KEYS.tabProject(tabId);
  return ((await chrome.storage.session.get(k))[k] as string | undefined) ?? null;
}

/** The project a tab's new notes on `site` go into, if it exists yet. */
async function resolve(site: string, tabId: number | null | undefined, projects: NoteProject[]): Promise<NoteProject | null> {
  const own = await tabPick(tabId);
  const p = own ? projects.find((x) => x.id === own && x.site === site) : undefined;
  return p ?? pickCurrent(site, projects, await getCurrentMap());
}

/** The tab's project, without creating anything (for GET_STATE). */
export async function currentFor(site: string, tabId: number | null | undefined): Promise<CurrentProject> {
  if (!site) return { site, projectId: null, suggestedName: '' };
  const p = await resolve(site, tabId, await getProjects());
  return { site, projectId: p?.id ?? null, suggestedName: autoProjectName(site, localDay()) };
}

/** The project a new note in this tab goes into; creates today's automatic
 *  one on the site's first note. Inside mutate. */
export async function ensureCurrent(site: string, tabId: number | null | undefined): Promise<NoteProject> {
  const projects = await getProjects();
  const found = await resolve(site, tabId, projects);
  if (found) return found;
  const day = localDay();
  const p = makeProject(site, autoProjectName(site, day), true, day);
  await putProjects([p]);
  await setCurrentMap({ ...(await getCurrentMap()), [site]: { id: p.id, day } });
  return p;
}

/** This tab's new notes go into `p`; it also becomes the site's default for
 *  tabs that haven't picked one (today). Inside mutate. */
export async function makeCurrent(p: NoteProject, tabId: number | null | undefined) {
  if (tabId != null) await chrome.storage.session.set({ [KEYS.tabProject(tabId)]: p.id });
  await setCurrentMap({ ...(await getCurrentMap()), [p.site]: { id: p.id, day: localDay() } });
}

/** Notes from before projects existed (or whose project is gone) go into
 *  automatic projects by site and the day they were written. Idempotent. */
export function migrateDrafts() {
  return mutate(async () => {
    const [drafts, projects] = await Promise.all([getDrafts(), getProjects()]);
    const known = new Set(projects.map((p) => p.id));
    const orphans = drafts.filter((d) => !d.projectId || !known.has(d.projectId));
    if (!orphans.length) return;
    const autos = new Map(projects.filter((p) => p.auto).map((p) => [`${p.site}|${p.day}`, p]));
    const added: NoteProject[] = [];
    const moved = orphans.map((d) => {
      const site = siteOf(d.pageUrl);
      const day = localDay(new Date(d.createdAt));
      let p = autos.get(`${site}|${day}`);
      if (!p) {
        p = makeProject(site, autoProjectName(site, day), true, day);
        autos.set(`${site}|${day}`, p);
        added.push(p);
      }
      return { ...d, projectId: p.id };
    });
    await putProjects(added);
    await putDrafts(moved);
  });
}
