/** Not in Firefox: a tab's sound can't be recorded there, so there is no call to name. */
export const hasNames = (): boolean => !("browser_specific_settings" in chrome.runtime.getManifest());
