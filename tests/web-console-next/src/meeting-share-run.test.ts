import { runShare } from "@web-console-next/lib/meetings/share-run";
import type { AttendeeRow } from "@web-console-next/lib/meetings/attendees";

const row = (email: string): AttendeeRow => ({ email, name: null, principal: { email }, has: false });
const [gina, tom] = [row("gina@x.org"), row("tom@x.org")];

/** What was asked of the server, in order; `fails` names the steps that throw. */
async function run(chosen: AttendeeRow[], transcript: boolean | undefined, fails: string[] = [], shown = true) {
  const log: string[] = [];
  const step = (name: string) => {
    log.push(name);
    return fails.includes(name) ? Promise.reject(new Error(name)) : Promise.resolve();
  };
  const { given, failure } = await runShare({ asShown: () => step("asked").then(() => shown), grant: (r) => step(r.email), finish: (people, open) => step(`${people.length}:${open ?? "-"}`) }, chosen, transcript);
  return { log, given: given.map((r) => r.email), failed: failure ? (failure.step === "person" ? failure.row.email : failure.step) : null };
}

describe("nobody gets more than was ticked, whatever fails (KX-4 review)", () => {
  it("closes the transcript before anyone is given the page", async () => {
    expect((await run([gina, tom], false)).log).toEqual(["0:false", "gina@x.org", "tom@x.org", "2:-"]);
    expect((await run([gina, tom], false, ["tom@x.org"])).log).toEqual(["0:false", "gina@x.org", "tom@x.org", "1:-"]);
  });

  it("gives nobody the page when it could not be closed", async () => {
    expect(await run([gina], false, ["0:false"])).toEqual({ log: ["0:false"], given: [], failed: "transcript" });
  });

  it("opens it last, and not when someone did not get the page", async () => {
    expect((await run([gina, tom], true)).log).toEqual(["gina@x.org", "tom@x.org", "2:true"]);
    expect(await run([gina, tom], true, ["tom@x.org"])).toEqual({ log: ["gina@x.org", "tom@x.org", "1:-"], given: ["gina@x.org"], failed: "tom@x.org" });
  });

  it("leaves it as it is when it was not touched, and is done though only the event was lost", async () => {
    expect(await run([gina], undefined, ["1:-"])).toEqual({ log: ["asked", "gina@x.org", "1:-"], given: ["gina@x.org"], failed: null });
    expect((await run([], undefined)).log).toEqual([]);
  });

  it("gives nobody the page when a colleague changed it since, or that can't be asked", async () => {
    expect(await run([gina], undefined, [], false)).toEqual({ log: ["asked"], given: [], failed: "changed" });
    expect(await run([gina], undefined, ["asked"])).toEqual({ log: ["asked"], given: [], failed: "changed" });
  });
});
