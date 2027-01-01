/**
 * Which phone this is, for the few things the design draws differently
 * (keeper-phones KZ-20): an Android phone has squarer corners, its own letters
 * and a title at the left. It is put on <html data-android> before first paint,
 * and styles/phone.css reads it; anything else looks as an iPhone does.
 */
export const ANDROID_ATTRIBUTE = "data-android";

/** The script the root layout inlines in <body>, ahead of the app. */
export const platformBootScript = `if(/Android/i.test(navigator.userAgent))document.documentElement.setAttribute("${ANDROID_ATTRIBUTE}","");`;
