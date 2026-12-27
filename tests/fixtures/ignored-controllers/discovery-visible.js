// Fixture for controller file discovery: a supported CommonJS `.js`
// controller next to the ignored .mjs/.cjs files (EXPSTO-RP2 B).
module.exports = {
  route: '/discovery-visible',
  handlers: [
    {
      method: 'get',
      path: '/',
      handler: (_req, res) => {
        res.json({ visible: true });
      },
    },
  ],
};
