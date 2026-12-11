// The standalone server. PORT, ORIGINS (comma separated) and TRUST_PROXY=1 configure it.
import { createServer } from 'node:http';
import { attachSignaling } from './attach.ts';

const port = Number(process.env.PORT ?? 8787);
const server = createServer((request, response) => {
  response.writeHead(request.url === '/health' ? 200 : 404).end();
});
attachSignaling(server, {
  origins: process.env.ORIGINS?.split(',').filter(Boolean),
  trustProxy: process.env.TRUST_PROXY === '1',
});
server.listen(port, () => console.log(`signaling listening on port ${port}`));
