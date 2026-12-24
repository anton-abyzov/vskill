// ---------------------------------------------------------------------------
// 1996: several skills of one install land side by side in one skills folder.
// Two that would share a folder (the same name, or names a case-insensitive
// filesystem takes for one) must not overwrite each other: which of them the
// user would end up with is then a matter of order.
// ---------------------------------------------------------------------------

import { foldPathCase } from "../installer/safe-segment.js";

/** `https://github.com/<owner>/<repo>/tree/<ref>/<folder>` for a skill's SKILL.md path. */
export function skillFolderUrl(owner: string, repo: string, ref: string, skillMdPath: string): string {
  const dir = skillMdPath.replace(/\/?SKILL\.md$/, "");
  return `https://github.com/${owner}/${repo}/tree/${ref}${dir ? `/${dir}` : ""}`;
}

/** Split `skills` into those with a folder of their own and the groups that would share one. */
export function splitSharedFolders<T extends { name: string; path?: string }>(skills: readonly T[]): { kept: T[]; clashes: T[][] } {
  const byFolder = new Map<string, T[]>();
  for (const s of skills) byFolder.set(foldPathCase(s.name), [...(byFolder.get(foldPathCase(s.name)) ?? []), s]);
  const groups = [...byFolder.values()];
  return { kept: groups.filter((g) => g.length === 1).flat(), clashes: groups.filter((g) => g.length > 1) };
}

/** The refusal for skills that would share one folder, naming how to install one of them. */
export function clashMessage(owner: string, repo: string, ref: string, clash: ReadonlyArray<{ name: string; path?: string }>): string {
  return (
    `${clash.length} skills of ${owner}/${repo} would install to one folder "${clash[0].name}", so none of them was installed. ` +
    `Install the one you want by its folder:\n${clash.map((s) => `    ${s.path ? skillFolderUrl(owner, repo, ref, s.path) : s.name}`).join("\n")}`
  );
}

/**
 * Plugins that hold a skill whose folder an earlier plugin (or another skill
 * of the same plugin) already takes with other content: plugin name -> why.
 * A folder that several plugins list identically is no conflict.
 */
export function pluginFolderClashes(
  plugins: ReadonlyArray<{ name: string; skills: ReadonlyArray<{ name: string; bundleSha: string }> }>,
): Map<string, string> {
  const taken = new Map<string, { plugin: string; name: string; bundleSha: string }>();
  const out = new Map<string, string>();
  for (const plugin of plugins) {
    const own = new Map(taken);
    let why: string | undefined;
    for (const s of plugin.skills) {
      const key = foldPathCase(s.name);
      const prior = own.get(key);
      if (prior && (prior.name !== s.name || prior.bundleSha !== s.bundleSha)) {
        why = `its skill "${s.name}" would overwrite "${prior.name}" of plugin ${prior.plugin}. Install one of the two plugins, or one skill by its folder URL`;
        break;
      }
      own.set(key, { plugin: plugin.name, name: s.name, bundleSha: s.bundleSha });
    }
    if (why) out.set(plugin.name, why);
    else for (const [k, v] of own) taken.set(k, v);
  }
  return out;
}
