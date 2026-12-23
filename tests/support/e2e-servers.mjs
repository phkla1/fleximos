// Where the servers for this run live. Set FLEXI_E2E_OFFSET to run a second,
// fully separate stack (own ports, own databases) alongside the first.
const offset = Number(process.env.FLEXI_E2E_OFFSET || 0);
export const ports = { site: 4173 + offset, foundation: 4510 + offset, ops: 4530 + offset, payments: 4542 + offset };
export const siteBase = `http://127.0.0.1:${ports.site}`;
export const foundationApi = `http://127.0.0.1:${ports.foundation}`;
export const opsApi = `http://127.0.0.1:${ports.ops}`;
export const paymentsApi = `http://127.0.0.1:${ports.payments}`;
