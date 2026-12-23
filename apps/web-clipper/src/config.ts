// Set by scripts/build.mjs, for the environment the build is of.
declare const __APP_ORIGIN__: string;
declare const __API_ORIGIN__: string;

export const APP_ORIGIN = __APP_ORIGIN__;
export const API_ORIGIN = __API_ORIGIN__;
/** What reading names in Google Meet (KV-9) and posting the notice there (KW-6) need. */
export const MEET_ORIGINS = ["https://meet.google.com/*", `${APP_ORIGIN}/*`];
