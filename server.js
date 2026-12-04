'use strict';
// Keep the familiar Debian command: node server.js
const path = require('node:path');
const { createHub } = require('./server.cjs');
const host = process.env.HR_HUB_HOST || '127.0.0.1';
const port = Number(process.env.PORT || 3001);
const server = createHub(process.env.HUB_DB || path.join(__dirname, 'regional.sqlite'), process.env.HUB_ADMIN_EMAIL, process.env.HUB_ADMIN_PASSWORD);
server.listen(port, host, () => console.log(`CCL Regional HR Hub V9 ready on ${host}:${port}.`));
