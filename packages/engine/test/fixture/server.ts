import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { buildSitemap, FIXTURE_PAGES, FIXTURE_ROBOTS_TXT, renderPage, type FixturePage } from './site.ts';

/**
 * Serves the fixture site on an ephemeral port.
 *
 * Ephemeral rather than fixed so parallel test runs never collide, and bound to
 * 127.0.0.1 so a test server is never reachable from outside the machine.
 */
export interface FixtureServer {
  origin: string;
  host: string;
  port: number;
  /** Requests received, in order — lets tests assert what was NOT fetched. */
  requests: string[];
  close(): Promise<void>;
  server: Server;
}

export async function startFixtureServer(options: { latencyMs?: number } = {}): Promise<FixtureServer> {
  const byPath = new Map<string, FixturePage>();
  for (const page of FIXTURE_PAGES) byPath.set(page.path, page);

  const requests: string[] = [];
  let host = '';

  const server = createServer((req, res) => {
    const url = req.url ?? '/';
    const path = url.split('?')[0] ?? '/';
    requests.push(path);

    const send = () => {
      // ---- Site-level resources ----
      if (path === '/robots.txt') {
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(FIXTURE_ROBOTS_TXT.replaceAll('HOST', host));
        return;
      }
      if (path === '/sitemap.xml') {
        res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8' });
        res.end(buildSitemap(host));
        return;
      }
      // Images exist so alt-text checks have real resources to reference.
      if (path.startsWith('/img/')) {
        res.writeHead(200, { 'Content-Type': 'image/png' });
        res.end(Buffer.from('89504e470d0a1a0a', 'hex'));
        return;
      }

      const page = byPath.get(path);
      if (!page) {
        res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><title>404</title><h1>Not Found</h1>');
        return;
      }

      const status = page.status ?? 200;
      const headers: Record<string, string> = {
        'Content-Type': page.contentType ?? 'text/html; charset=utf-8',
        ...(page.headers ?? {}),
      };
      if (page.redirectTo) headers['Location'] = page.redirectTo;

      res.writeHead(status, headers);
      // HEAD and 3xx carry no body.
      if (req.method === 'HEAD' || (status >= 300 && status < 400)) {
        res.end();
        return;
      }
      res.end(renderPage(page, host));
    };

    if (options.latencyMs) setTimeout(send, options.latencyMs);
    else send();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  host = `127.0.0.1:${address.port}`;

  return {
    origin: `http://${host}`,
    host,
    port: address.port,
    requests,
    server,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      ),
  };
}
