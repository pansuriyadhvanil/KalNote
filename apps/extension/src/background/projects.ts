import {
  autoProjectName,
  localDay,
  pickCurrent,
  siteOf,
  type CurrentProject,
  type NoteProject,
} from '@pagenote/shared/messages';
import { getCurrentMap, getDrafts, getProjects, mutate, setCurrentMap, setDrafts, setProjects } from './state';

/** PageNote projects: one automatic project per site per day, plus any the
 *  user creates. Functions marked "inside mutate" must run in a `mutate()`
 *  callback (the chain isn't re-entrant). */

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

/** The active tab's project, without creating anything (for GET_STATE). */
export async function currentFor(site: string): Promise<CurrentProject> {
  const [projects, map] = await Promise.all([getProjects(), getCurrentMap()]);
  return { site, projectId: site ? (pickCurrent(site, projects, map)?.id ?? null) : null, suggestedName: site ? autoProjectName(site, localDay()) : '' };
}

/** The project a new note on `site` goes into; creates today's automatic one
 *  on the first note. Inside mutate. */
export async function ensureCurrent(site: string): Promise<NoteProject> {
  const [projects, map] = await Promise.all([getProjects(), getCurrentMap()]);
  const day = localDay();
  let p = pickCurrent(site, projects, map, day);
  if (!p) {
    p = makeProject(site, autoProjectName(site, day), true, day);
    await setProjects([...projects, p]);
  }
  if (map[site]?.id !== p.id || map[site]?.day !== day) await setCurrentMap({ ...map, [site]: { id: p.id, day } });
  return p;
}

/** Makes `p` the project its site's new notes go to (for today). Inside mutate. */
export async function makeCurrent(p: NoteProject) {
  await setCurrentMap({ ...(await getCurrentMap()), [p.site]: { id: p.id, day: localDay() } });
}

/** Notes from before projects existed (or whose project is gone) go into
 *  automatic projects by site and the day they were written. Idempotent. */
export function migrateDrafts() {
  return mutate(async () => {
    const [drafts, projects] = await Promise.all([getDrafts(), getProjects()]);
    const known = new Set(projects.map((p) => p.id));
    if (drafts.every((d) => d.projectId && known.has(d.projectId))) return;
    const autos = new Map(projects.filter((p) => p.auto).map((p) => [`${p.site}|${p.day}`, p]));
    const added: NoteProject[] = [];
    const next = drafts.map((d) => {
      if (d.projectId && known.has(d.projectId)) return d;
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
    if (added.length) await setProjects([...projects, ...added]);
    await setDrafts(next);
  });
}
