// Fixture for controller file discovery: a CommonJS `.cjs` file that the
// file-based loader must NOT mount, but must warn about (EXPSTO-RP2 B).
module.exports = {
  route: '/also-never-mounted',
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
