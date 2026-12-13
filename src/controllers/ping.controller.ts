import type { ExtRequest, ExtResponse } from '../lib/types';

/**
 * Minimal lauffähiger Beispiel-Controller.
 * Er dient dazu, die mit `npm start` geladene Default-Konfiguration
 * (controllersPath: ./src/controllers) funktionsfähig zu halten und
 * gleichzeitig das Controller-Contract aus docs/controllers.md lebendig
 * zu dokumentieren.
 */
export default {
  route: '/ping',
  handlers: [
    {
      method: 'get',
      path: '/',
      secure: false,
      handler: (_req: ExtRequest, res: ExtResponse) => {
        res.json({ pong: true });
      },
    },
  ],
};
