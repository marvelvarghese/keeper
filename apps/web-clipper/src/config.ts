// Set by scripts/build.mjs, for the environment the build is of.
declare const __APP_ORIGIN__: string;
declare const __API_ORIGIN__: string;

export const APP_ORIGIN = __APP_ORIGIN__;
export const API_ORIGIN = __API_ORIGIN__;
/** KW-6: what posting the notice needs, asked for when it is turned on: having it is being on. */
export const NOTICE_ORIGINS = ["https://meet.google.com/*", `${APP_ORIGIN}/*`];
