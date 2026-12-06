import { FakeIDBFactory, uninstallFakeIndexedDB } from "./fake-indexeddb";

// The fake answers on timers. A timer that outlives its test fires after the environment is torn down, where
// jsdom's EventTarget rejects the global `Event` ("parameter 1 is not of type 'Event'") and vitest fails the
// whole job with every test green. The fake's uninstall must therefore stop every timer it has pending.

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 20));

afterEach(() => {
  uninstallFakeIndexedDB();
});

describe("the fake IndexedDB", () => {
  it("answers an open that nobody uninstalled", async () => {
    const factory = new FakeIDBFactory().install();
    const answered = new Promise<void>((resolve) => factory.open("lodge", 1).addEventListener("success", () => resolve()));
    await answered;
  });

  it("fires no pending timer after an uninstall", async () => {
    const factory = new FakeIDBFactory().install();
    const events: string[] = [];
    const opening = factory.open("lodge", 1);
    opening.addEventListener("success", () => events.push("open"));
    const deleting = factory.deleteDatabase("workshop");
    deleting.addEventListener("success", () => events.push("delete"));
    uninstallFakeIndexedDB();
    await settle();
    expect(events).toEqual([]);
  });

  it("schedules nothing from the objects of an uninstalled factory", async () => {
    const factory = new FakeIDBFactory().install();
    const opening = factory.open("lodge", 1);
    opening.addEventListener("upgradeneeded", () => opening.result?.createObjectStore("rows"));
    await new Promise<void>((resolve) => opening.addEventListener("success", () => resolve()));
    const db = opening.result;
    if (db === undefined) throw new Error("the fake did not open");
    uninstallFakeIndexedDB();
    const events: string[] = [];
    const put = db.transaction("rows", "readwrite").objectStore("rows").put({ id: "a" });
    put.addEventListener("success", () => events.push("put"));
    await settle();
    expect(events).toEqual([]);
  });
});
