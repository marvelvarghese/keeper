/** KT-7: where a workspace's identity provider sends SCIM: the API's own address, not the app's. */
export function scimBaseUrl(apiUrl: string, orgId: string): string {
  return `${apiUrl.replace(/\/+$/, "")}/scim/v2/${orgId}`;
}
