// Entry point: node server/index.mjs
import { createApp, createConfig } from './app.mjs';

async function loadSeed() {
  try {
    const mod = await import('../src/data/mockData.ts');
    return {
      threads: mod.INITIAL_THREADS,
      contacts: mod.INITIAL_CONTACTS,
    };
  } catch (err) {
    console.warn('seed: could not load src/data/mockData.ts, starting empty', err.message);
    return { threads: [], contacts: [] };
  }
}

const config = createConfig(process.env);
const seed = process.env.DEMO_SEED === '0' ? { threads: [], contacts: [] } : await loadSeed();
const server = createApp({ config, seed, contacts: seed.contacts || [] });

server.listen(config.port, config.host, () => {
  console.log(
    `petros-call listening on http://${config.host}:${config.port}${config.basePath || ''}/ ` +
      `(gateway=${config.gateway.configured ? config.gateway.url : 'demo'}, apns=${config.apns.configured ? 'on' : 'off'})`,
  );
});
