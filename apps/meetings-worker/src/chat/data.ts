// How the chat's model is shown text that people wrote.

/** Text others wrote, inside tags it cannot close. */
export function asData(attributes: Record<string, string>, text: string): string {
  const attrs = Object.entries(attributes).map(([k, v]) => ` ${k}="${v.replace(/[<>"&]/g, " ")}"`).join("");
  return `<keeper-data${attrs}>\n${text.replace(/<(\/?)keeper-data/gi, "<$1keeper_data")}\n</keeper-data>`;
}
