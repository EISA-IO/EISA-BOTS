// The links (symlinks and junctions) inside the Eisa Bots folder, and how they
// survive a copy.
//
// Tools keep links in the folder: pnpm's package links in runtime\hermes-agent,
// uv's Python junctions, the Hugging Face cache's snapshot links, OpenClaw's
// plugin links. Windows Explorer's copy and paste does not copy a folder link:
// it leaves an empty folder in its place. A zip cannot hold one either, and a
// junction always names its target by full path, so after a move it still
// points into the old folder.
//
// So the folder carries a list of its own links (data/eisa-bots-links.json,
// kept up to date while the app runs), and every start makes again whichever
// of them the copy lost.

import { copyFileSync, existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, rmdirSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import path from 'node:path';

/**
 * @typedef {object} LinkRecord
 * @property {string} link     Where the link is, from the root.
 * @property {string} target   Rooted: where it leads, from the root. Otherwise the link's own relative target.
 * @property {boolean} dir     It leads to a folder.
 * @property {boolean} rooted  The link named its target by full path (a junction).
 */

/** The folders of the root that hold links. */
export const LINK_TOPS = ['runtime', 'data'];
/** Never walked: large, and no tool keeps a link of its own in them. */
const NO_LINKS = new Set(['blobs', '__pycache__', 'objects']);

/** @param {string} root @param {string} at  A full path. @returns {boolean} Whether it is inside the root. */
function inFolder(root, at) {
  const inside = path.relative(root, at);
  return Boolean(inside) && !inside.startsWith('..') && !path.isAbsolute(inside);
}

/**
 * What to write down about one link, or nothing when it is dangling or leads
 * out of the folder (such a link is the user's own, and is right wherever the
 * folder goes or wrong in a way no list can mend).
 * @param {string} root @param {string} rel  The link, from the root.
 * @returns {LinkRecord | undefined}
 */
function record(root, rel) {
  try {
    const at = path.join(root, rel);
    const target = readlinkSync(at);
    const dir = statSync(at).isDirectory(); // throws on a dangling link
    if (!path.isAbsolute(target)) return { link: rel, target, dir, rooted: false };
    return inFolder(root, target) ? { link: rel, target: path.relative(root, target), dir, rooted: true } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Every link under one folder of the root. Blocks while it walks: for the
 * package builder, which is a script of its own.
 * @param {string} root
 * @param {string} rel  A folder, from the root.
 * @param {(rel: string) => boolean} [keep]  Folders for which this is false are not entered.
 * @returns {LinkRecord[]}
 */
export function linksIn(root, rel, keep = () => true) {
  /** @type {LinkRecord[]} */
  const found = [];
  if (!keep(rel)) return found;
  let entries;
  try {
    entries = readdirSync(path.join(root, rel), { withFileTypes: true });
  } catch {
    return found;
  }
  for (const entry of entries) {
    const at = path.join(rel, entry.name);
    if (entry.isSymbolicLink()) {
      const link = record(root, at);
      if (link) found.push(link);
    } else if (entry.isDirectory()) {
      found.push(...linksIn(root, at, keep));
    }
  }
  return found;
}

/**
 * The same walk without holding the app up: one folder at a time, giving way
 * to everything else in between.
 * @param {string} root
 * @returns {Promise<LinkRecord[]>}
 */
export async function findLinks(root) {
  /** @type {LinkRecord[]} */
  const found = [];
  const queue = [...LINK_TOPS];
  for (let rel = queue.pop(); rel !== undefined; rel = queue.pop()) {
    let entries;
    try {
      entries = await readdir(path.join(root, rel), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const at = path.join(rel, entry.name);
      if (entry.isSymbolicLink()) {
        const link = record(root, at);
        if (link) found.push(link);
      } else if (entry.isDirectory() && !NO_LINKS.has(entry.name)) {
        queue.push(at);
      }
    }
  }
  return found;
}

/** @param {string} file @returns {LinkRecord[]} The list a file holds; empty when there is none or it cannot be read. */
export function readLinkList(file) {
  try {
    const listed = JSON.parse(readFileSync(file, 'utf8'));
    return Array.isArray(listed) ? listed.filter((l) => l && typeof l.link === 'string' && typeof l.target === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * The list to keep: every link found now, and each older one that is not in
 * place at the moment but whose folder is still there. A copy that has not
 * been mended yet (its target did not arrive, the disk was read-only) must
 * not lose the knowledge of what it is missing.
 * @param {string} root @param {LinkRecord[]} before @param {LinkRecord[]} found
 * @returns {LinkRecord[]}
 */
export function mergeLinks(root, before, found) {
  const key = (/** @type {LinkRecord} */ l) => l.link.toLowerCase();
  const now = new Set(found.map(key));
  const kept = before.filter((old) => {
    if (now.has(key(old))) return false;
    const at = path.join(root, old.link);
    // Still a link (a dangling one), or lost: worth another try. A real file or a filled folder took its place: done with.
    const st = lstatSync(at, { throwIfNoEntry: false });
    if (!st) return existsSync(path.dirname(at));
    return st.isSymbolicLink() || (st.isDirectory() && isEmpty(at));
  });
  return [...found, ...kept].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
}

/** @param {string} dir */
function isEmpty(dir) {
  try {
    return readdirSync(dir).length === 0;
  } catch {
    return false;
  }
}

/**
 * Makes again each listed link that is not in place:
 * - missing (a zip, or a copy that skips links);
 * - an empty folder where a folder link was (Explorer's copy and paste);
 * - a junction that leads out of this folder or nowhere (the folder moved).
 * A real file, or a folder with something in it, is left alone: that copy
 * followed the link and holds what the link led to.
 *
 * Nothing is made that would lead out of the folder, whatever the list says,
 * and nothing under a top folder that is itself a link (a test folder sharing
 * another install's runtime): that folder's links are the other install's.
 * @param {string} root @param {LinkRecord[]} listed
 * @param {boolean} [lostToo]  Also make the missing ones again. Right after a move or a copy; in a folder that
 *   stayed where it was, a missing link is one a tool removed on purpose.
 * @returns {{ made: number, failed: number }}
 */
export function restoreLinks(root, listed, lostToo = true) {
  let made = 0;
  let failed = 0;
  const shared = new Set(LINK_TOPS.filter((top) => lstatSync(path.join(root, top), { throwIfNoEntry: false })?.isSymbolicLink()));
  for (const { link, target, dir, rooted } of listed) {
    const at = path.join(root, link);
    const to = rooted ? path.join(root, target) : path.resolve(path.dirname(at), target);
    try {
      if (shared.has(link.split(/[\\/]/)[0]) || !inFolder(root, at) || !inFolder(root, to)) continue;
      // Its folder or its target did not come along: nothing to make.
      if (!existsSync(path.dirname(at)) || !existsSync(to)) continue;
      const st = lstatSync(at, { throwIfNoEntry: false });
      if (!st && !lostToo) continue;
      if (st?.isSymbolicLink()) {
        // A relative link is right wherever the folder is. A junction that leads
        // to something inside this folder is too, even when a tool has pointed it
        // elsewhere since the list was made.
        if (!rooted || (inFolder(root, readlinkSync(at)) && existsSync(at))) continue;
        removeLink(at);
      } else if (st?.isDirectory()) {
        if (!dir || !isEmpty(at)) continue;
        rmdirSync(at); // refuses a folder that is not empty
      } else if (st) {
        continue;
      }
      if (rooted && dir) symlinkSync(to, at, 'junction');
      else makeLink(rooted ? to : target, to, at, dir);
      made++;
    } catch {
      failed++;
    }
  }
  return { made, failed };
}

/** Removes the link only, never what it leads to. @param {string} at */
function removeLink(at) {
  try {
    unlinkSync(at);
  } catch {
    rmdirSync(at);
  }
}

/**
 * A link as it was. Windows lets only an administrator (or Developer Mode)
 * make a symlink, so without that right a folder becomes a junction and a
 * file a copy.
 * @param {string} target  As the link stored it. @param {string} to  The same, resolved.
 * @param {string} at @param {boolean} dir
 */
function makeLink(target, to, at, dir) {
  try {
    symlinkSync(target, at, dir ? 'dir' : 'file');
  } catch {
    if (dir) symlinkSync(to, at, 'junction');
    else copyFileSync(to, at);
  }
}

/**
 * Brings the list up to date. Written only when it changed.
 * @param {string} root @param {string} file
 * @returns {Promise<number>} How many links the folder has.
 */
export async function refreshLinkList(root, file) {
  const next = JSON.stringify(mergeLinks(root, readLinkList(file), await findLinks(root)));
  let before = '';
  try {
    before = readFileSync(file, 'utf8');
  } catch {
    // No list yet.
  }
  if (next !== before) writeFileSync(file, next);
  return JSON.parse(next).length;
}
