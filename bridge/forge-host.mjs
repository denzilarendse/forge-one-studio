import http from 'node:http';
import {
  cpSync,
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { createGzip, gzipSync } from 'node:zlib';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.apk': 'application/vnd.android.package-archive',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
  '.map': 'application/json; charset=utf-8',
};

function safeSlug(value = 'app') {
  return String(value)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64) || 'app';
}

function hostRoot(workspace) { return join(workspace, '.forge', 'host'); }
function sitesRoot(workspace) { return join(hostRoot(workspace), 'sites'); }
function downloadsRoot(workspace) { return join(hostRoot(workspace), 'downloads'); }
function registryPath(workspace) { return join(hostRoot(workspace), 'registry.json'); }

function ensure(workspace) {
  mkdirSync(sitesRoot(workspace), { recursive: true });
  mkdirSync(downloadsRoot(workspace), { recursive: true });
  if (!existsSync(registryPath(workspace))) {
    writeFileSync(
      registryPath(workspace),
      JSON.stringify({ version: 1, sites: {}, artifacts: [] }, null, 2) + '\n',
      'utf8',
    );
  }
}

function readRegistry(workspace) {
  ensure(workspace);
  try {
    const parsed = JSON.parse(readFileSync(registryPath(workspace), 'utf8'));
    return {
      version: Number(parsed.version || 1),
      sites: parsed.sites && typeof parsed.sites === 'object' ? parsed.sites : {},
      artifacts: Array.isArray(parsed.artifacts) ? parsed.artifacts : [],
    };
  } catch {
    return { version: 1, sites: {}, artifacts: [] };
  }
}

function saveRegistry(workspace, data) {
  ensure(workspace);
  writeFileSync(registryPath(workspace), JSON.stringify(data, null, 2) + '\n', 'utf8');
}

function safeInside(root, path) {
  const full = resolve(root, path);
  const rel = relative(root, full);
  if (rel === '' || (!rel.startsWith('..' + sep) && rel !== '..')) return full;
  throw new Error('Path escapes workspace');
}

function sha256(path) {
  const hash = createHash('sha256');
  hash.update(readFileSync(path));
  return hash.digest('hex');
}

function walkSize(dir) {
  let bytes = 0;
  let files = 0;
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const st = statSync(path);
    if (st.isDirectory()) {
      const nested = walkSize(path);
      bytes += nested.bytes;
      files += nested.files;
    } else if (st.isFile()) {
      bytes += st.size;
      files += 1;
    }
  }
  return { bytes, files };
}

function detectOutput(workspace) {
  for (const rel of ['dist', 'out', 'build', 'www']) {
    const path = join(workspace, rel);
    if (existsSync(path) && statSync(path).isDirectory()) return rel;
  }
  return null;
}

function packageName(workspace) {
  try {
    return JSON.parse(readFileSync(join(workspace, 'package.json'), 'utf8')).name || basename(workspace);
  } catch {
    return basename(workspace);
  }
}

function releaseId() {
  return new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14) + '-' + randomBytes(3).toString('hex');
}

function publicBase() {
  return String(process.env.FORGE_HOST_PUBLIC_URL || '').trim().replace(/\/$/, '');
}

function primarySite() {
  return safeSlug(String(process.env.FORGE_HOST_PRIMARY_SITE || '').trim());
}

function withPublicUrl(item) {
  const base = publicBase();
  return base && item.urlPath ? { ...item, publicUrl: base + item.urlPath } : item;
}

export { isIpAllowed, parseIpList, errorPage };

export function forgeHostStatus(workspace) {
  const registry = readRegistry(workspace);
  return {
    root: hostRoot(workspace),
    sites: registry.sites,
    artifacts: registry.artifacts.map(({ path: _path, ...artifact }) => artifact),
    host: {
      defaultBind: process.env.FORGE_HOST_HOST || '127.0.0.1',
      defaultPort: Number(process.env.FORGE_HOST_PORT || 4080),
      publicUrl: publicBase() || null,
      primarySite: String(process.env.FORGE_HOST_PRIMARY_SITE || '').trim() || null,
      publicBindRequiresExplicitEnv: true,
    },
    note: 'Forge Host is separate from Forge Bridge. Public hosting never exposes /bridge APIs.',
  };
}

export function publishSite(workspace, { site, sourceDir } = {}) {
  ensure(workspace);
  const slug = safeSlug(site || packageName(workspace));
  const rel = sourceDir || detectOutput(workspace);
  if (!rel) throw new Error('No site output directory detected. Build first or provide sourceDir.');
  const src = safeInside(workspace, rel);
  if (!existsSync(src) || !statSync(src).isDirectory()) throw new Error('Site source directory not found.');

  const id = releaseId();
  const dest = join(sitesRoot(workspace), slug, 'releases', id);
  mkdirSync(dirname(dest), { recursive: true });
  cpSync(src, dest, { recursive: true, errorOnExist: true });
  const summary = walkSize(dest);

  const registry = readRegistry(workspace);
  registry.sites[slug] ??= { current: null, releases: [] };
  registry.sites[slug].releases.unshift({
    id,
    createdAt: new Date().toISOString(),
    sourceDir: rel,
    ...summary,
  });
  registry.sites[slug].current = id;
  saveRegistry(workspace, registry);

  return withPublicUrl({ site: slug, releaseId: id, urlPath: `/sites/${slug}/`, sourceDir: rel, ...summary });
}

export function rollbackSite(workspace, { site, releaseId: target } = {}) {
  const slug = safeSlug(site);
  const registry = readRegistry(workspace);
  const entry = registry.sites[slug];
  if (!entry) throw new Error('Site not found.');
  const id = target || entry.releases.find((release) => release.id !== entry.current)?.id;
  if (!id || !entry.releases.some((release) => release.id === id)) throw new Error('Release not found.');
  entry.current = id;
  saveRegistry(workspace, registry);
  return withPublicUrl({ site: slug, current: id, urlPath: `/sites/${slug}/` });
}

export function publishArtifact(workspace, { path, name, kind = 'file', metadata = {} } = {}) {
  ensure(workspace);
  const src = safeInside(workspace, path || '');
  if (!existsSync(src) || !statSync(src).isFile()) throw new Error('Artifact file not found.');

  const filename = (name || basename(src)).replace(/[^A-Za-z0-9._-]/g, '-');
  const id = releaseId();
  const stored = `${id}-${filename}`;
  const dest = join(downloadsRoot(workspace), stored);
  cpSync(src, dest);
  const st = statSync(dest);
  const item = {
    id,
    kind,
    name: filename,
    stored,
    createdAt: new Date().toISOString(),
    bytes: st.size,
    sha256: sha256(dest),
    metadata,
  };

  const registry = readRegistry(workspace);
  registry.artifacts.unshift(item);
  saveRegistry(workspace, registry);
  return withPublicUrl({ ...item, urlPath: `/downloads/${encodeURIComponent(stored)}` });
}

export function listPublished(workspace) {
  const registry = readRegistry(workspace);
  return {
    sites: registry.sites,
    artifacts: registry.artifacts.map((artifact) => withPublicUrl({
      ...artifact,
      urlPath: `/downloads/${encodeURIComponent(artifact.stored)}`,
    })),
  };
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]);
}

function htmlIndex(workspace) {
  const { sites, artifacts } = listPublished(workspace);
  const siteRows = Object.entries(sites)
    .map(([slug, site]) => `<li><a href="/sites/${encodeURIComponent(slug)}/">${escapeHtml(slug)}</a><small>${escapeHtml(site.current || '')}</small></li>`)
    .join('') || '<li>No published sites yet.</li>';
  const appRows = artifacts
    .filter((artifact) => artifact.kind === 'apk')
    .map((artifact) => `<li><a href="${artifact.urlPath}">${escapeHtml(artifact.name)}</a><small>${(artifact.bytes / 1024 / 1024).toFixed(2)} MB • SHA-256 ${escapeHtml(artifact.sha256)}</small></li>`)
    .join('') || '<li>No APKs published yet.</li>';

  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Forge Host</title><style>body{font:16px system-ui;max-width:900px;margin:40px auto;padding:0 20px;background:#0a0f1c;color:#eef3ff}a{color:#8ec5ff}small{color:#9aa7bd;display:block;margin-top:4px;overflow-wrap:anywhere}li{margin:14px 0}.card{background:#121a2b;border:1px solid #26334d;border-radius:16px;padding:20px;margin:20px 0}</style></head><body><h1>Forge Host</h1><p>Self-hosted releases and Android downloads.</p><div class="card"><h2>Sites</h2><ul>${siteRows}</ul></div><div class="card"><h2>Android APK downloads</h2><ul>${appRows}</ul></div></body></html>`;
}


function latestApk(workspace) {
  const { artifacts } = listPublished(workspace);
  return artifacts.find((artifact) => artifact.kind === 'apk') || null;
}

function servePrimarySite(workspace, req, res, url) {
  const slugRaw = String(process.env.FORGE_HOST_PRIMARY_SITE || '').trim();
  if (!slugRaw) return false;
  const slug = safeSlug(slugRaw);
  const registry = readRegistry(workspace);
  const entry = registry.sites[slug];
  if (!entry?.current) return false;
  const base = join(sitesRoot(workspace), slug, 'releases', entry.current);
  let path = staticPath(base, url.pathname || '/');
  if (existsSync(path) && statSync(path).isDirectory()) path = join(path, 'index.html');
  if (!existsSync(path)) {
    const fallback = join(base, 'index.html');
    if (!existsSync(fallback)) return false;
    path = fallback;
  }
  if (req.method === 'HEAD') {
    res.writeHead(200, {
      ...securityHeaders(),
      'Content-Type': MIME[extname(path).toLowerCase()] || 'application/octet-stream',
      'Content-Length': statSync(path).size,
    });
    res.end();
    return true;
  }
  sendFile(res, req, path);
  return true;
}

function staticPath(root, urlPath) {
  const clean = decodeURIComponent(urlPath).replace(/\\/g, '/').replace(/^\/+/, '');
  const full = resolve(root, clean);
  const rel = relative(root, full);
  if (rel === '' || (!rel.startsWith('..' + sep) && rel !== '..')) return full;
  throw new Error('Forbidden');
}

function securityHeaders() {
  return {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy': "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'",
  };
}
function parseIpList(value='') {
  return String(value)
    .split(',')
    .map(s => s.trim())
    .filter(s => s.length > 0);
}

function ipMatchesPattern(ip, pattern) {
  // Supports exact IP and CIDR-style prefix match (e.g. 192.168.1.0/24 via first octet grouping)
  if (ip === pattern) return true;
  if (pattern.includes('/')) {
    const [base, bits] = pattern.split('/');
    const prefixLen = Number(bits);
    if (!prefixLen) return ip === base;
    const ipParts = ip.split('.').map(Number);
    const baseParts = base.split('.').map(Number);
    if (ipParts.some(p => p === undefined || p < 0 || p > 255) || baseParts.some(p => p === undefined || p < 0 || p > 255)) return false;
    for (let i = 0; i < 4; i++) {
      const startBit = i * 8;
      const endBit = startBit + 8;
      const relevantBits = Math.min(8, Math.max(0, prefixLen - startBit));
      if (relevantBits <= 0) continue;
      const mask = (0xFF << (8 - relevantBits)) & 0xFF;
      if ((ipParts[i] & mask) !== (baseParts[i] & mask)) return false;
    }
    return true;
  }
  // Support wildcard prefix like 192.168.1.*
  if (pattern.includes('*')) {
    const patternParts = pattern.split('.');
    const ipParts = ip.split('.');
    if (patternParts.length !== ipParts.length) return false;
    return patternParts.every((p, i) => p === '*' || p === ipParts[i]);
  }
  return false;
}

function isIpAllowed(ip, allowList, denyList) {
  if (!ip) return false;
  // Deny list takes precedence
  if (denyList.length > 0 && denyList.some(p => ipMatchesPattern(ip, p))) return false;
  // If allow list is configured, IP must be in it
  if (allowList.length > 0 && !allowList.some(p => ipMatchesPattern(ip, p))) return false;
  return true;
}



function errorPage(statusCode, errorPageDir) {
  const page = join(errorPageDir, `${statusCode}.html`);
  if (existsSync(page)) {
    try { return readFileSync(page, 'utf8'); } catch {}
  }
  const messages = { 403: 'Forbidden', 404: 'Not Found', 405: 'Method Not Allowed', 500: 'Internal Server Error' };
  return `<html><head><title>${statusCode} ${messages[statusCode] || 'Error'}</title></head><body><h1>${statusCode} ${messages[statusCode] || 'Error'}</h1><p>Forge One Studio</p></body></html>`;
}

function errorResponse(res, statusCode, headers, errorPageDir, message) {
  res.writeHead(statusCode, headers);
  return res.end(errorPage(statusCode, errorPageDir));
}


function sendFile(res, req, path) {
  const ext = extname(path).toLowerCase();
  const acceptEncoding = String(req.headers['accept-encoding'] || '');
  const canGzip = acceptEncoding.includes('gzip') && ['.html', '.css', '.js', '.json', '.svg', '.txt', '.xml', '.webmanifest'].includes(ext);
  const data = createReadStream(path);
  const headers = {
    ...securityHeaders(),
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
  };
  if (canGzip) {
    headers['Content-Encoding'] = 'gzip';
    headers['Vary'] = 'Accept-Encoding';
    res.writeHead(200, headers);
    data.pipe(createGzip()).pipe(res);
  } else {
    res.writeHead(200, headers);
    data.pipe(res);
  }
}

export function createForgeHost(
  workspace,
  {
    host = process.env.FORGE_HOST_HOST || '127.0.0.1',
    port = Number(process.env.FORGE_HOST_PORT || 4080),
    allowIps = parseIpList(process.env.FORGE_HOST_ALLOW_IPS || ''),
    denyIps = parseIpList(process.env.FORGE_HOST_DENY_IPS || ''),
    timeoutMs = Number(process.env.FORGE_HOST_TIMEOUT_MS || 30000),
  } = {},
) {
  ensure(workspace);
  const logFile = join(hostRoot(workspace), 'access.log');
  const errorPageDir = join(hostRoot(workspace), 'error-pages');
  const server = http.createServer((req, res) => {
    const startTime = Date.now();
    const clientIp = req.socket?.remoteAddress || '';
    // Connection timeout
    res.setTimeout(timeoutMs, () => {
      if (!res.writableEnded) {
        res.writeHead(503, { ...securityHeaders(), 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Request timeout');
      }
    });
    // IP access control
    if (!isIpAllowed(clientIp, allowIps, denyIps)) {
      res.writeHead(403, { ...securityHeaders(), 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(errorPage(403, errorPageDir));
    }
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { ...securityHeaders(), Allow: 'GET, HEAD' });
        return res.end('Method not allowed');
      }

      if (url.pathname === '/forge/' || (url.pathname === '/' && !String(process.env.FORGE_HOST_PRIMARY_SITE || '').trim())) {
        res.writeHead(200, {
          ...securityHeaders(),
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-cache',
        });
        return req.method === 'HEAD' ? res.end() : res.end(htmlIndex(workspace));
      }

      if (url.pathname === '/.well-known/forge-app.json' || url.pathname === '/appcast.json') {
        const apk = latestApk(workspace);
        const body = JSON.stringify({
          generatedAt: new Date().toISOString(),
          publicUrl: publicBase() || null,
          latestApk: apk ? {
            name: apk.name,
            bytes: apk.bytes,
            sha256: apk.sha256,
            createdAt: apk.createdAt,
            metadata: apk.metadata || {},
            url: apk.publicUrl || apk.urlPath,
          } : null,
        }, null, 2);
        res.writeHead(200, { ...securityHeaders(), 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache' });
        return req.method === 'HEAD' ? res.end() : res.end(body);
      }

      if (url.pathname.startsWith('/downloads/')) {
        const stored = decodeURIComponent(url.pathname.slice('/downloads/'.length));
        const registry = readRegistry(workspace);
        const item = registry.artifacts.find((artifact) => artifact.stored === stored);
        if (!item) return void errorResponse(res, 404, securityHeaders(), errorPageDir);
        const path = join(downloadsRoot(workspace), item.stored);
        if (!existsSync(path)) return void errorResponse(res, 404, securityHeaders(), errorPageDir);
        res.setHeader('Content-Disposition', `attachment; filename="${item.name.replace(/"/g, '')}"`);
        if (req.method === 'HEAD') {
          res.writeHead(200, {
            ...securityHeaders(),
            'Content-Type': MIME['.apk'],
            'Content-Length': statSync(path).size,
          });
          return res.end();
        }
        return sendFile(res, req, path);
      }

      if (String(process.env.FORGE_HOST_PRIMARY_SITE || '').trim() && !url.pathname.startsWith('/sites/') && !url.pathname.startsWith('/downloads/') && url.pathname !== '/forge/') {
        if (servePrimarySite(workspace, req, res, url)) return;
      }

      const match = url.pathname.match(/^\/sites\/([^/]+)(\/.*)?$/);
      if (match) {
        const slug = safeSlug(decodeURIComponent(match[1]));
        const registry = readRegistry(workspace);
        const entry = registry.sites[slug];
        if (!entry?.current) return void res.writeHead(404, securityHeaders()).end('Site not found');
        const base = join(sitesRoot(workspace), slug, 'releases', entry.current);
        let rel = match[2] || '/';
        let path = staticPath(base, rel);
        if (existsSync(path) && statSync(path).isDirectory()) path = join(path, 'index.html');
        if (!existsSync(path)) {
          const fallback = join(base, 'index.html');
          if (existsSync(fallback)) path = fallback;
          else return void errorResponse(res, 404, securityHeaders(), errorPageDir);
        }
        if (req.method === 'HEAD') {
          res.writeHead(200, {
            ...securityHeaders(),
            'Content-Type': MIME[extname(path).toLowerCase()] || 'application/octet-stream',
            'Content-Length': statSync(path).size,
          });
          return res.end();
        }
        return sendFile(res, req, path);
      }

      return errorResponse(res, 404, securityHeaders(), errorPageDir);
    } catch (error) {
      return errorResponse(res, 500, { ...securityHeaders(), 'Content-Type': 'text/html; charset=utf-8' }, errorPageDir, error.message);
    } finally {
      const duration = Date.now() - startTime;
      const logLine = `${new Date().toISOString()} ${req.method} ${req.url} ${res.statusCode || 0} ${duration}ms ${req.socket?.remoteAddress || '-'}
`;
      try { require('node:fs').appendFileSync(logFile, logLine); } catch {}
    }
  });

  return {
    server,
    host,
    port,
    start() {
      return new Promise((resolveStart, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          server.off('error', reject);
          resolveStart({ host, port, url: `http://${host}:${port}` });
        });
      });
    },
    stop() {
      return new Promise((resolveStop) => {
        if (!server.listening) return resolveStop({ stopped: true });
        server.close(() => resolveStop({ stopped: true }));
      });
    },
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const workspace = resolve(
    (process.env.FORGE_WORKSPACE_ROOT || join(process.env.HOME || process.cwd(), 'forge-workspace'))
      .replace(/^~(?=\/|$)/, process.env.HOME || ''),
  );
  const host = createForgeHost(workspace);
  host.start().then((info) => console.log(`Forge Host serving ${info.url}`));
}
