// Auto-connect rules are checked once per install at startup; tests of other startup work begin after that check.
const root = decodeURIComponent(new URL("..", (import.meta as { url?: string }).url).pathname).replace(/\/$/, "");
export const installChecked = { "auto-connect-outdated": root };
