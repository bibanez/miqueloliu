import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import YAML from 'yaml';
import vm from 'node:vm';

const root = process.cwd();
async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'miqueloliu-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  for (const name of ['content', 'scripts', 'templates', 'admin', 'css', 'js', 'img', 'uploads', 'index.html', 'biografia.html', 'catalogue.html', 'recordings.html', 'premsa.html', 'contact.html', 'package.json']) {
    await fs.cp(path.join(root, name), path.join(dir, name), { recursive: true });
  }
  await fs.symlink(path.join(root, 'node_modules'), path.join(dir, 'node_modules'), 'dir');
  return dir;
}
function build(dir, environment = {}, validateOnly = false) {
  const result = spawnSync(process.execPath, ['scripts/build.mjs', ...(validateOnly ? ['--validate-only'] : [])], {
    cwd: dir, encoding: 'utf8', env: { ...process.env, NETLIFY: '', CONTEXT: '', ...environment },
  });
  return { ...result, output: result.stdout + result.stderr };
}
const read = (dir, file) => fs.readFile(path.join(dir, file), 'utf8');
const save = (dir, file, value) => fs.writeFile(path.join(dir, file), JSON.stringify(value));
async function catalogue(dir) {
  return vm.runInNewContext(`${await read(dir, 'dist/js/data/works.js')}\nWORKS;`);
}

test('Doodem leads chamber works and successive negative orders put new works first', async t => {
  const dir = await fixture(t);
  let result = build(dir);
  assert.equal(result.status, 0, result.output);
  assert.equal((await catalogue(dir)).find(section => section.id === 'cambra').works[0].id, 'doodem');
  const config = YAML.parse(await read(dir, 'dist/admin/config.yml'));
  const order = config.collections.find(c => c.name === 'works').fields.find(f => f.name === 'order');
  assert.equal(order.widget, 'work-order');
  assert.match(await read(dir, 'dist/admin/index.html'), /src="\/admin\/work-order.js"/);
  assert.ok(await read(dir, 'dist/admin/work-order.js'));
  for (const [id, value] of [['zz-nova', -2], ['zz-seguent', -3]]) {
    await save(dir, `content/works/${id}.json`, { id, category: 'cambra', order: value, title: { ca: id } });
    result = build(dir);
    assert.equal(result.status, 0, result.output);
    assert.equal((await catalogue(dir)).find(section => section.id === 'cambra').works[0].id, id);
    assert.ok(JSON.parse(await read(dir, 'dist/admin/work-order.json')).orders.includes(value));
  }
  await save(dir, 'content/works/zz-seguent.json', { id: 'zz-seguent', category: 'cambra', order: -3.5, title: { ca: 'Prova' } });
  result = build(dir, {}, true);
  assert.notEqual(result.status, 0);
  assert.match(result.output, /Ordre invàlid/);
});

test('production emits the site and GitHub CMS without source documents or deployment secrets', async t => {
  const dir = await fixture(t);
  const result = build(dir, { NETLIFY: 'true', CONTEXT: 'production' });
  assert.equal(result.status, 0, result.output);
  const config = YAML.parse(await read(dir, 'dist/admin/config.yml'));
  assert.equal(config.backend.name, 'github');
  assert.equal(config.backend.repo, 'bibanez/miqueloliu');
  assert.equal(config.backend.site_domain, 'miqueloliu.netlify.app');
  assert.equal(config.publish_mode, 'editorial_workflow');
  assert.equal(config.show_preview_links, true);
  assert.equal(config.site_url, 'https://miqueloliu.com');
  assert.equal(config.backend.branch, 'main');
  assert.equal(config.local_backend, undefined);
  const outputs = await fs.readdir(path.join(dir, 'dist'));
  for (const privateFile of ['content', 'documentacio', 'auth-worker', 'wrangler.jsonc', 'package.json', '.git']) assert.ok(!outputs.includes(privateFile));
  const contact = await read(dir, 'dist/contact.html');
  assert.match(contact, /href="mailto:miqueloliu@miqueloliu\.com"/);
  assert.match(contact, /id="copy-email-btn"/);
  const admin = await read(dir, 'dist/admin/index.html');
  assert.match(admin, /decap-cms@3\.15\.1/);
  assert.match(admin, /randomUUID/);
  assert.ok(admin.indexOf('/admin/markdown-it.min.js') < admin.indexOf('/admin/preview.js'));
  assert.ok((await read(dir, 'dist/admin/markdown-it.min.js')).length > 0);
  assert.equal(config.collections.find(collection => collection.name === 'works').preview_path, '/catalogue.html#work-{{slug}}');
  assert.equal(config.collections.find(collection => collection.name === 'press').preview_path, '/premsa.html');
  for (const collection of config.collections) {
    for (const entry of collection.files || [collection]) {
      const route = entry.preview_path.split('#')[0];
      assert.ok(await read(dir, `dist/${route === '/' ? 'index.html' : route.slice(1)}`));
    }
  }
  assert.ok(await read(dir, 'dist/recordings.html'));
  assert.ok(await read(dir, 'dist/premsa/escrit-llibre-dhores-ramon-humet.html'));
  assert.ok(await read(dir, 'dist/uploads/angel-terrible.mp3'));
  assert.match(await read(dir, 'dist/js/data/works.js'), /"id":"doodem"/);
});

test('an editor can create a new work and programme note without adding an HTML template', async t => {
  const dir = await fixture(t);
  const work = {
    id: 'prova-nova', category: 'cambra', order: 0, title: { ca: 'Prova & llum' },
    programmeNote: { sections: [{ language: 'ca', title: 'Prova & llum', blocks: [
      { type: 'prose', body: 'Una **nota** nova.' },
      { type: 'poem', text: 'Primer vers\nSegon vers\n\nUna altra estrofa <script>' },
      { type: 'poem', text: 'Vers amb autoria', attribution: '— Autoria & llum\nLlibre <script>\nTraducció' },
      { type: 'poem', text: 'Vers sense autoria', attribution: '  \n  ' },
    ] }] },
  };
  await save(dir, 'content/works/prova-nova.json', work);
  let result = build(dir);
  assert.equal(result.status, 0, result.output);
  const page = await read(dir, 'dist/obres/prova-nova.html');
  assert.match(page, /<strong>nota<\/strong>/);
  assert.match(page, /work-info-stanza-break/);
  assert.match(page, /Una altra estrofa &lt;script&gt;/);
  assert.match(page, /Vers amb autoria<\/p><p class="work-info-poem-attribution">— Autoria &amp; llum<span class="work-info-poem-source">Llibre &lt;script&gt;\nTraducció<\/span><\/p><\/div>/);
  assert.equal((page.match(/class="work-info-poem-attribution"/g) || []).length, 1);
  const angel = await read(dir, 'dist/obres/angel-terrible.html');
  assert.equal((angel.match(/class="work-info-poem-attribution">Rainer Maria Rilke/g) || []).length, 3);
  assert.match(await read(dir, 'dist/js/data/work-info.js'), /obres\/prova-nova.html/);
  work.archived = true;
  await save(dir, 'content/works/prova-nova.json', work);
  result = build(dir);
  assert.equal(result.status, 0, result.output);
  assert.doesNotMatch(await read(dir, 'dist/js/data/works.js'), /"id":"prova-nova"/);
  assert.ok(await read(dir, 'dist/obres/prova-nova.html'));
  assert.doesNotMatch(await read(dir, 'dist/sitemap.xml'), /obres\/prova-nova/);
  assert.match(await read(dir, 'dist/obres/prova-nova.html'), /name="robots" content="noindex, follow"/);
  work.programmeNote.sections[0].blocks[2].attribution = { ca: 'Autoria' };
  await save(dir, 'content/works/prova-nova.json', work);
  result = build(dir, {}, true);
  assert.notEqual(result.status, 0);
  assert.match(result.output, /Atribució invàlida/);
});

test('contact changes update the address shown, linked and copied', async t => {
  const dir = await fixture(t);
  const contact = JSON.parse(await read(dir, 'content/pages/contact.json'));
  contact.contactEmail = 'editor@example.com';
  await save(dir, 'content/pages/contact.json', contact);
  const result = build(dir);
  assert.equal(result.status, 0, result.output);
  const page = await read(dir, 'dist/contact.html');
  const emailLink = page.match(/<a href="mailto:([^"]+)" class="contact-email-link">([^<]+)<\/a>/);
  assert.equal(emailLink?.[1], contact.contactEmail);
  assert.equal(emailLink?.[2], contact.contactEmail);
  assert.doesNotMatch(page, /<form\b|mqoliu@gmail\.com|miqueloliu@miqueloliu\.com/);

  let copyAddress;
  const copyButton = { addEventListener(type, listener) { if (type === 'click') copyAddress = listener; } };
  const copyToast = { classList: { add() {} } };
  let copied;
  const script = page.match(/<script>\s*(const PageInit = [\s\S]*?)<\/script>/)[1];
  vm.runInNewContext(`${script}\nPageInit.contact();`, {
    document: {
      getElementById: id => ({ 'copy-email-btn': copyButton, 'copy-toast': copyToast })[id],
      querySelector: selector => selector === '.contact-email-link' ? { textContent: emailLink[2] } : null,
    },
    navigator: { clipboard: { async writeText(value) { copied = value; } } },
    I18n: { currentLang: () => 'ca' },
    TRANSLATIONS: { ca: { 'contact.copy.copied': 'Copiat al porta-retalls' } },
    setTimeout() {},
  });
  await copyAddress();
  assert.equal(copied, contact.contactEmail);
  assert.equal(copyToast.textContent, 'Copiat al porta-retalls');
});

test('missing nested audio and unsafe asset paths fail before publication', async t => {
  const dir = await fixture(t);
  const work = JSON.parse(await read(dir, 'content/works/pluja.json'));
  work.parts = [{ id: 'prova', recordings: [{ id: 'audio', title: 'Prova', src: '/audio/missing.mp3' }] }];
  await save(dir, 'content/works/pluja.json', work);
  let result = build(dir, {}, true);
  assert.notEqual(result.status, 0);
  assert.match(result.output, /No existeix el fitxer/);
  work.parts = []; work.links = { score: 'javascript:alert(1)' };
  await save(dir, 'content/works/pluja.json', work);
  result = build(dir, {}, true);
  assert.notEqual(result.status, 0);
  assert.match(result.output, /URL no vàlida/);
});

test('deploy previews point editors to production and do not expose an active CMS', async t => {
  const dir = await fixture(t);
  const contact = JSON.parse(await read(dir, 'content/pages/contact.json'));
  contact.contactEmail = 'draft@example.com';
  await save(dir, 'content/pages/contact.json', contact);
  const result = build(dir, { NETLIFY: 'true', CONTEXT: 'deploy-preview' });
  assert.equal(result.status, 0, result.output);
  const admin = await read(dir, 'dist/admin/index.html');
  assert.match(admin, /https:\/\/miqueloliu.netlify.app\/admin\//);
  assert.doesNotMatch(admin, /decap-cms.js/);
  await assert.rejects(read(dir, 'dist/admin/config.yml'), { code: 'ENOENT' });
  await assert.rejects(read(dir, 'dist/admin/markdown-it.min.js'), { code: 'ENOENT' });
  assert.match(await read(dir, 'dist/contact.html'), /mailto:draft@example.com/);
  assert.match(await read(dir, 'dist/contact.html'), /name="robots" content="noindex, follow"/);
  assert.match(await read(dir, 'dist/robots.txt'), /Disallow: \/\n/);
  assert.match(await read(dir, 'dist/_headers'), /\/\*\n  X-Robots-Tag: noindex, nofollow/);
});

test('public pages expose content, navigation, canonical metadata and a complete sitemap without JavaScript', async t => {
  const dir = await fixture(t);
  const result = build(dir, { CONTEXT: 'production' });
  assert.equal(result.status, 0, result.output);
  const sitemap = await read(dir, 'dist/sitemap.xml');
  const urls = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(match => match[1]);
  assert.equal(new Set(urls).size, urls.length);
  assert.ok(urls.includes('https://miqueloliu.com/'));
  assert.ok(urls.includes('https://miqueloliu.com/recordings'));
  assert.ok(urls.includes('https://miqueloliu.com/obres/angel-terrible'));
  assert.ok(urls.includes('https://miqueloliu.com/premsa/escrit-llibre-dhores-ramon-humet'));
  assert.doesNotMatch(sitemap, /\.html|\/admin|mockup|documentacio/);
  const titles = new Set();
  for (const url of urls) {
    const route = new URL(url).pathname;
    const html = await read(dir, `dist/${route === '/' ? 'index' : route.slice(1)}.html`);
    assert.equal((html.match(/rel="canonical"/g) || []).length, 1);
    assert.ok(html.includes(`<link rel="canonical" href="${url}">`));
    assert.match(html, /name="description" content="[^"]+"/);
    assert.match(html, /property="og:url"/);
    assert.doesNotMatch(html, /name="robots" content="noindex/);
    assert.match(html, /<div id="nav-container">\s*<nav>/);
    assert.match(html, /data-i18n="nav.biography">Biografia<\/a>/);
    assert.match(html, /<h1\b[^>]*>[^<]+<\/h1>/);
    const title = html.match(/<title>([^<]+)<\/title>/)[1];
    assert.ok(!titles.has(title), `Duplicate title: ${title}`);
    titles.add(title);
    const structured = JSON.parse(html.match(/type="application\/ld\+json">([^<]+)<\/script>/)[1]);
    assert.equal(structured['@graph'][0].name, 'Miquel Oliu');
    assert.equal(structured['@graph'][2].url, url);
  }
  const catalogueHtml = await read(dir, 'dist/catalogue.html');
  const workData = await catalogue(dir);
  for (const category of workData) for (const work of category.works) {
    assert.ok(catalogueHtml.includes(`id="work-${work.id}"`), `Missing static work: ${work.id}`);
  }
  assert.match(catalogueHtml, /href="obres\/angel-terrible.html"/);
  assert.ok(!urls.includes('https://miqueloliu.com/obres/set-cants-veu'));
  assert.match(await read(dir, 'dist/obres/set-cants-veu.html'), /rel="canonical" href="https:\/\/miqueloliu.com\/obres\/set-cants"/);
  assert.match(await read(dir, 'dist/index.html'), /data-i18n="home.hero.subtitle">compositor<\/p>/);
  assert.match(await read(dir, 'dist/obres/angel-terrible.html'), /class="work-detail-lang-block is-active" lang="ca"/);
  assert.match(await read(dir, 'dist/robots.txt'), /Sitemap: https:\/\/miqueloliu.com\/sitemap.xml/);
});
