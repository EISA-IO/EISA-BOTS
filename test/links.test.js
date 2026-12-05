// The folder's own list of its links, and how a copy that lost them is
// mended: Explorer's copy and paste leaves an empty folder where a folder link
// was, a zip holds none, and a junction of a moved folder leads to the old place.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { findLinks, linksIn, mergeLinks, readLinkList, refreshLinkList, restoreLinks } from '../src/main/links.js';

/** A root with a package folder, and what a copy of it would hold. @param {string} name */
function folder(name) {
  // realpath: on macOS the temp folder is itself behind a link.
  const root = path.join(realpathSync(mkdtempSync(path.join(tmpdir(), 'eisa-links-'))), name);
  mkdirSync(path.join(root, 'runtime', 'store', 'pkg', 'lib'), { recursive: true });
  writeFileSync(path.join(root, 'runtime', 'store', 'pkg', 'lib', 'index.js'), 'module.exports = 1;');
  mkdirSync(path.join(root, 'runtime', 'app', 'node_modules'), { recursive: true });
  mkdirSync(path.join(root, 'data', 'python', 'cpython-3.11.15'), { recursive: true });
  writeFileSync(path.join(root, 'data', 'python', 'cpython-3.11.15', 'python.exe'), 'python');
  return root;
}
/** The three kinds an install holds. */
const listed = [
  { link: path.join('data', 'python', 'cpython-3.11'), target: path.join('data', 'python', 'cpython-3.11.15'), dir: true, rooted: true },
  { link: path.join('runtime', 'app', 'node_modules', 'pkg'), target: path.join('..', '..', 'store', 'pkg'), dir: true, rooted: false },
  { link: path.join('runtime', 'app', 'index.js'), target: path.join('..', 'store', 'pkg', 'lib', 'index.js'), dir: false, rooted: false },
];
const sorted = (/** @type {{ link: string }[]} */ links) => [...links].sort((a, b) => a.link.localeCompare(b.link));

test('a zip or a copy that skips links: every listed link is made again, and works', () => {
  const root = folder('unzipped');
  assert.deepEqual(restoreLinks(root, listed), { made: 3, failed: 0 });
  assert.equal(readFileSync(path.join(root, 'data', 'python', 'cpython-3.11', 'python.exe'), 'utf8'), 'python');
  assert.equal(readFileSync(path.join(root, 'runtime', 'app', 'node_modules', 'pkg', 'lib', 'index.js'), 'utf8'), 'module.exports = 1;');
  assert.equal(readFileSync(path.join(root, 'runtime', 'app', 'index.js'), 'utf8'), 'module.exports = 1;');
  // Nothing left to do on the next start.
  assert.deepEqual(restoreLinks(root, listed), { made: 0, failed: 0 });
});

test('Explorer copy and paste: an empty folder where a folder link was becomes the link again; a copied file stays', () => {
  const root = folder('pasted');
  mkdirSync(path.join(root, 'data', 'python', 'cpython-3.11'));
  mkdirSync(path.join(root, 'runtime', 'app', 'node_modules', 'pkg'));
  writeFileSync(path.join(root, 'runtime', 'app', 'index.js'), 'module.exports = 1;');
  assert.deepEqual(restoreLinks(root, listed), { made: 2, failed: 0 });
  assert.ok(lstatSync(path.join(root, 'data', 'python', 'cpython-3.11')).isSymbolicLink());
  assert.ok(lstatSync(path.join(root, 'runtime', 'app', 'node_modules', 'pkg')).isSymbolicLink());
  assert.ok(lstatSync(path.join(root, 'runtime', 'app', 'index.js')).isFile());
  assert.equal(readFileSync(path.join(root, 'data', 'python', 'cpython-3.11', 'python.exe'), 'utf8'), 'python');
});

test('a copy that followed the links holds real folders: they are left as they are', () => {
  const root = folder('followed');
  const copy = path.join(root, 'runtime', 'app', 'node_modules', 'pkg');
  mkdirSync(copy);
  writeFileSync(path.join(copy, 'own.txt'), 'kept');
  assert.deepEqual(restoreLinks(root, [listed[1]]), { made: 0, failed: 0 });
  assert.ok(lstatSync(copy).isDirectory() && !lstatSync(copy).isSymbolicLink());
  assert.equal(readFileSync(path.join(copy, 'own.txt'), 'utf8'), 'kept');
});

test('a link whose folder or target did not come along is not made, and nothing outside the root is touched', () => {
  const root = folder('partial');
  assert.deepEqual(restoreLinks(root, [
    { link: path.join('data', 'gone', 'link'), target: path.join('data', 'python', 'cpython-3.11.15'), dir: true, rooted: true },
    { link: path.join('data', 'python', 'cpython-3.12'), target: path.join('data', 'python', 'cpython-3.12.1'), dir: true, rooted: true },
    { link: path.join('..', 'outside'), target: path.join('data', 'python', 'cpython-3.11.15'), dir: true, rooted: true },
  ]), { made: 0, failed: 0 });
  assert.equal(existsSync(path.join(root, '..', 'outside')), false);
  assert.equal(existsSync(path.join(root, 'data', 'python', 'cpython-3.12')), false);
});

test('a junction of a moved folder leads into the old place: it is pointed into this one; a healthy one is not touched', () => {
  const old = folder('old-place');
  const root = folder('new-place');
  const at = path.join(root, 'data', 'python', 'cpython-3.11');
  // As a copy that keeps junctions brings it: still naming the old folder.
  symlinkSync(path.join(old, 'data', 'python', 'cpython-3.11.15'), at, 'junction');
  assert.deepEqual(restoreLinks(root, [listed[0]]), { made: 1, failed: 0 });
  assert.equal(path.relative(root, readlinkSync(at).replace(/[\/]+$/, '')), path.join('data', 'python', 'cpython-3.11.15'));
  // A tool moved the junction on to a newer Python since the list was made: the list does not undo that.
  const newer = path.join(root, 'data', 'python', 'cpython-3.11.16');
  mkdirSync(newer);
  const moved = path.join(root, 'data', 'python', 'moved-on');
  symlinkSync(newer, moved, 'junction');
  assert.deepEqual(restoreLinks(root, [{ ...listed[0], link: path.join('data', 'python', 'moved-on') }]), { made: 0, failed: 0 });
  assert.equal(path.relative(root, readlinkSync(moved).replace(/[\\/]+$/, '')), path.join('data', 'python', 'cpython-3.11.16'));
});

test('the list: what the folder holds is found, kept in a file, and a link the copy lost stays listed until it is mended', async () => {
  const root = folder('listed');
  assert.deepEqual(restoreLinks(root, listed), { made: 3, failed: 0 });
  // A link that leads out of the folder is the user's own, and a dangling one cannot be made again: neither is listed.
  symlinkSync(path.dirname(root), path.join(root, 'data', 'outside'), 'junction');
  symlinkSync(path.join(root, 'data', 'never-there'), path.join(root, 'data', 'dangling'), 'junction');
  const found = await findLinks(root);
  // Without the right to make symlinks, Windows gave a junction for the folder and a copy for the file.
  const real = found.filter((l) => !l.rooted).length;
  assert.ok(found.some((l) => l.link === listed[0].link && l.rooted && l.dir && l.target === listed[0].target), JSON.stringify(found));
  assert.ok(found.every((l) => !/outside|dangling/.test(l.link)));
  assert.equal(found.length, real === 2 ? 3 : found.length);
  assert.deepEqual(sorted([...linksIn(root, 'runtime'), ...linksIn(root, 'data')]), sorted(found));
  assert.deepEqual(linksIn(root, 'runtime', (rel) => rel !== path.join('runtime', 'app')), []);

  const file = path.join(root, 'data', 'eisa-bots-links.json');
  assert.equal(await refreshLinkList(root, file), found.length);
  assert.deepEqual(sorted(readLinkList(file)), sorted(found));
  assert.deepEqual(readLinkList(path.join(root, 'data', 'no-such-list.json')), []);

  // The same list in a copy that lost its folder links: found none of them, keeps all of them.
  const copy = folder('copy-of-listed');
  mkdirSync(path.join(copy, 'data', 'python', 'cpython-3.11'));
  const kept = mergeLinks(copy, listed, []);
  assert.deepEqual(sorted(kept), sorted(listed));
  // Once a real folder with files has taken a link's place, or its folder is gone, it is listed no more.
  writeFileSync(path.join(copy, 'data', 'python', 'cpython-3.11', 'python.exe'), 'a real copy');
  assert.deepEqual(mergeLinks(copy, [listed[0], { ...listed[1], link: path.join('runtime', 'removed', 'pkg') }], []), []);
});

test('a list that names a target outside the folder makes nothing: no link of ours ever leads out', () => {
  const root = folder('tampered');
  const outside = path.join(path.dirname(root), 'someone-elses');
  mkdirSync(outside);
  assert.deepEqual(restoreLinks(root, [
    { link: path.join('data', 'python', 'cpython-3.11'), target: path.join('..', 'someone-elses'), dir: true, rooted: true },
    { link: path.join('runtime', 'app', 'node_modules', 'pkg'), target: path.join('..', '..', '..', '..', 'someone-elses'), dir: true, rooted: false },
  ]), { made: 0, failed: 0 });
  assert.equal(existsSync(path.join(root, 'data', 'python', 'cpython-3.11')), false);
  assert.equal(existsSync(path.join(root, 'runtime', 'app', 'node_modules', 'pkg')), false);
});

test('in a folder that stayed where it was, a link that is gone was removed on purpose; an emptied folder is still a copy\'s mark', () => {
  const root = folder('stayed');
  mkdirSync(path.join(root, 'data', 'python', 'cpython-3.11'));
  assert.deepEqual(restoreLinks(root, listed, false), { made: 1, failed: 0 });
  assert.ok(lstatSync(path.join(root, 'data', 'python', 'cpython-3.11')).isSymbolicLink());
  assert.equal(existsSync(path.join(root, 'runtime', 'app', 'node_modules', 'pkg')), false);
  assert.equal(existsSync(path.join(root, 'runtime', 'app', 'index.js')), false);
});

test('a top folder that is itself a link belongs to another install: nothing under it is mended', () => {
  const real = folder('the-install');
  // A test root that shares the install's data folder through a junction, and carries the install's list.
  const borrowed = path.join(path.dirname(real), 'borrowing');
  mkdirSync(path.join(borrowed, 'runtime'), { recursive: true });
  symlinkSync(path.join(real, 'data'), path.join(borrowed, 'data'), 'junction');
  mkdirSync(path.join(real, 'data', 'python', 'cpython-3.11'));
  assert.deepEqual(restoreLinks(borrowed, [listed[0]]), { made: 0, failed: 0 });
  assert.ok(!lstatSync(path.join(real, 'data', 'python', 'cpython-3.11')).isSymbolicLink(), 'the install\'s own folder is as it was');
});
