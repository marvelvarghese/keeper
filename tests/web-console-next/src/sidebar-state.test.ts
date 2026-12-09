import { parseSidebarState, sidebarBootScript, sidebarStorageKey } from "@web-console-next/lib/sidebar-state";

describe("the sidebar's remembered state", () => {
  it("is open unless it was collapsed", () => {
    expect(parseSidebarState("collapsed")).toBe("collapsed");
    expect(parseSidebarState("open")).toBe("open");
    expect(parseSidebarState(null)).toBe("open");
    expect(parseSidebarState("nonsense")).toBe("open");
  });

  it("is stored under the app's storage prefix", () => {
    expect(sidebarStorageKey("keeper.next")).toBe("keeper.next.sidebar");
  });
});

describe("sidebarBootScript", () => {
  // Run the script the way a browser would, against stand-ins.
  const run = (stored: string | null | Error) => {
    const attributes: Record<string, string> = {};
    const localStorage = {
      getItem: (key: string) => {
        if (stored instanceof Error) throw stored;
        return key === "keeper.next.sidebar" ? stored : null;
      },
    };
    const document = {
      documentElement: { setAttribute: (name: string, value: string) => void (attributes[name] = value) },
    };
    new Function("localStorage", "document", sidebarBootScript("keeper.next"))(localStorage, document);
    return attributes;
  };

  it("marks <html> collapsed before the app paints", () => {
    expect(run("collapsed")).toEqual({ "data-sidebar": "collapsed" });
  });
  it("leaves <html> alone when the sidebar is open or was never touched", () => {
    expect(run("open")).toEqual({});
    expect(run(null)).toEqual({});
  });
  it("does nothing, quietly, when storage is refused", () => {
    expect(() => run(new Error("SecurityError"))).not.toThrow();
  });
  it("cannot be broken out of by a storage prefix", () => {
    const script = sidebarBootScript('x"});alert(1);//');
    expect(() => new Function("localStorage", "document", script)).not.toThrow();
    expect(script).toContain(JSON.stringify('x"});alert(1);//.sidebar'));
  });
});
