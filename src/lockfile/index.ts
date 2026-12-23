export type { VskillLock, SkillLockEntry } from "./types.js";
export {
  readLockfile,
  writeLockfile,
  ensureLockfile,
  addSkillToLock,
  removeSkillFromLock,
  readSkillsShLock,
} from "./lockfile.js";
export { findProjectRoot, getProjectRoot } from "./project-root.js";
export { migrateLockEntry, migrateLock } from "./migration.js";
export { computeBundleSha, isVcsMetadataPath, BUNDLE_HASH_PREFIX } from "./bundle-hash.js";
export type { BundleHashInput } from "./bundle-hash.js";
