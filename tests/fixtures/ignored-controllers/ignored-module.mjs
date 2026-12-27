// Fixture for controller file discovery: an ESM `.mjs` file that the
// file-based loader must NOT mount, but must warn about (EXPSTO-RP2 B).
export default {
  route: '/never-mounted',
  handlers: [
    {
      method: 'get',
      path: '/',
      handler: (_req, res) => {
        res.json({ should: 'never be reached' });
      },
    },
  ],
};
