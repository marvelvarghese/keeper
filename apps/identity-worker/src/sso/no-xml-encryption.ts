// What `xml-encryption` is in this Worker (wrangler's `alias`). node-saml loads
// it for encrypted assertions, which Keeper does not take, and it needs
// `node:fs`, which this Worker's compatibility date does not have.

const refuse = (): never => {
  throw new Error("Encrypted assertions are not supported");
};
export const decrypt = refuse;
export const encrypt = refuse;
export const decryptKeyInfo = refuse;
