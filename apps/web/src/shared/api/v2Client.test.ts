import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cloneEntity, createEntity, createModelEntityByRelPath, entityContentWithId, deleteEntity, moveEntities, moveSingleEntity, patchEntity, renameEntity, tryPatchModelBatch } from "./v2Client";

describe("v2Client.tryPatchModelBatch", () => {
  const items = [{ locator: "modelEntities/Stage/Customer", expectedId: 7, patch: { sources: [] } }];

  afterEach(() => vi.unstubAllGlobals());

  it("only falls back on a plain FastAPI route miss", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ detail: "Not Found" }, { status: 404 }));
    vi.stubGlobal("fetch", fetch);
    await expect(tryPatchModelBatch(items)).resolves.toBe(false);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it.each([
    [404, { code: "not_found", message: "Missing entity" }],
    [409, { message: "Dirty workspace" }],
    [500, { message: "Save failed" }],
    [200, {}],
  ] as const)("does not replay a failed or ambiguous response (%i)", async (status, body) => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json(body, { status }));
    vi.stubGlobal("fetch", fetch);
    await expect(tryPatchModelBatch(items)).rejects.toMatchObject({ status });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("does not retry after a network error", async () => {
    const fetch = vi.fn().mockRejectedValueOnce(new Error("disconnected"));
    vi.stubGlobal("fetch", fetch);
    await expect(tryPatchModelBatch(items)).rejects.toThrow("disconnected");
    expect(fetch).toHaveBeenCalledOnce();
  });
});

describe("v2Client.moveEntities", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/entities/move")) {
        return new Response(JSON.stringify({ items: [{ locator: "moved" }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith("/entities/move-single")) {
        return new Response(JSON.stringify({ item: { locator: "renamed" } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith("/entities/rename")) {
        return new Response(JSON.stringify({ item: { locator: "renamed" } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith("/entities/clone")) {
        return new Response(JSON.stringify({ items: [{ locator: "cloned" }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith("/entities/modelEntities/Raw/Sales/")) {
        return new Response(JSON.stringify({ items: [{ locator: "deleted" }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith("/entities/folders/Raw/Sales")) {
        return new Response(JSON.stringify({ items: [{ locator: "deleted-folder" }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith("/model/save")) {
        return new Response("{}", {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      throw new Error(`Unexpected fetch: ${url} ${init?.method || "GET"}`);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("uses /entities/move for model entity locators", async () => {
    const result = await moveEntities("/modelEntities/ZoneA/Customer", "/modelEntities/ZoneB/Customer");

    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      expect.stringMatching(/\/entities\/move$/),
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ from: "/modelEntities/ZoneA/Customer", to: "/modelEntities/ZoneB/Customer" }),
      }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      expect.stringMatching(/\/model\/save$/),
      expect.objectContaining({ method: "POST" }),
    );
    expect(result).toEqual([{ locator: "moved" }]);
  });

  it("uses /entities/move for folder locators", async () => {
    await moveEntities("/folders/ZoneA/ProductA", "/folders/ZoneB/ProductB");

    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      expect.stringMatching(/\/entities\/move$/),
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ from: "/folders/ZoneA/ProductA", to: "/folders/ZoneB/ProductB" }),
      }),
    );
  });

  it("uses /entities/rename for entity renames", async () => {
    const result = await renameEntity("/properties/domain", "businessDomain");

    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      expect.stringMatching(/\/entities\/rename$/),
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ from: "/properties/domain", to: "businessDomain" }),
      }),
    );
    expect(result).toEqual({ locator: "renamed" });
  });

  it("uses /entities/move-single when an entity changes folders", async () => {
    await moveSingleEntity("/propertyValues/domain/internal", "/propertyValues/category/internal", { save: false });

    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/\/entities\/move-single$/),
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          from: "/propertyValues/domain/internal",
          to: "/propertyValues/category/internal",
        }),
      }),
    );
  });

  it("uses PUT /entities/clone for entity clones", async () => {
    const result = await cloneEntity("/modelEntities/ZoneA/Customer", "/modelEntities/ZoneA/Customer_copy", {
      save: false,
    });

    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      expect.stringMatching(/\/entities\/clone$/),
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify({
          locator: "/modelEntities/ZoneA/Customer",
          newLocator: "/modelEntities/ZoneA/Customer_copy",
        }),
      }),
    );
    expect(result).toEqual({ locator: "cloned" });
  });

  it("uses DELETE /entities with model folder subtree locators", async () => {
    await deleteEntity("/modelEntities/Raw/Sales/", { save: false });

    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      expect.stringMatching(/\/entities\/modelEntities\/Raw\/Sales\/$/),
      expect.objectContaining({ method: "DELETE" }),
    );
  });

  it("uses DELETE /entities with folder metadata locators", async () => {
    await deleteEntity("/folders/Raw/Sales", { save: false });

    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      expect.stringMatching(/\/entities\/folders\/Raw\/Sales$/),
      expect.objectContaining({ method: "DELETE" }),
    );
  });
});

describe("v2Client collection creation", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("encodes the selected source file without adding it to the entity body or saving early", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ item: { name: "New" } })));
    vi.stubGlobal("fetch", fetchMock);
    const body = { name: "New", property: "Priority" };
    const sourceFile = "Base/Custom/Values ä & #.json";

    await createEntity("/propertyValues/Priority/New", body, { sourceFile, save: false });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const parsed = new URL(url, "http://localhost");
    expect(parsed.pathname).toBe("/entities/propertyValues/Priority/New");
    expect(parsed.searchParams.get("sourceFile")).toBe(sourceFile);
    expect(parsed.hash).toBe("");
    expect(init).toMatchObject({ method: "PUT", body: JSON.stringify(body) });
  });

  it("keeps creation without a target compatible and saves once by default", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);

    await createEntity("dataTypes/New", { name: "New", targets: {} });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][0]).toMatch(/\/entities\/dataTypes\/New$/);
    expect(fetchMock.mock.calls[1][0]).toMatch(/\/model\/save$/);
  });

  it("surfaces a patch conflict without creating or saving anything", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => Response.json({ error: "Files changed on disk." }, { status: 409 }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(patchEntity("/modelEntities/Core/Customer", { description: "Draft" }))
      .rejects.toMatchObject({ status: 409, message: "Files changed on disk." });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1]?.method).toBe("PATCH");
  });

  it("keeps existing items on PATCH without a file placement parameter", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);
    const options = { sourceFile: "Base/Custom/Values.json", save: false };

    await patchEntity("/propertyValues/Priority/Existing", { displayName: "Changed" }, options);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/\/entities\/propertyValues\/Priority\/Existing$/),
      expect.objectContaining({ method: "PATCH", body: JSON.stringify({ displayName: "Changed" }) }),
    );
  });

  it("sends explicit dynamic-field replacement and deletion options", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);

    await patchEntity("/propertyValues/Priority/Existing", { name: "Existing" }, {
      save: false,
      replaceExtraFields: true,
      deleteExtraFields: ["attr_1", "attr_2"],
    });

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const parsed = new URL(url, "http://localhost");
    expect(parsed.pathname).toBe("/entities/propertyValues/Priority/Existing");
    expect(parsed.searchParams.get("replaceExtraFields")).toBe("true");
    expect(parsed.searchParams.getAll("deleteExtraFields")).toEqual(["attr_1", "attr_2"]);
    expect(init).toMatchObject({ method: "PATCH", body: JSON.stringify({ name: "Existing" }) });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("backend entity IDs", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("returns the actual backend model entity without a client ID", async () => {
    const entity = { id: Number.MAX_SAFE_INTEGER, name: "New", sources: [] };
    const fetchMock = vi.fn<typeof fetch>(async () => Response.json({ item: { entity } }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await createModelEntityByRelPath("Model/Raw/New.json", { name: "New" }, { save: false })).toEqual(entity);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toMatch(/\/entities\/modelEntities\/Raw\/New$/);
    expect(JSON.parse(fetchMock.mock.calls[0][1]!.body as string)).toEqual({ name: "New" });
  });

  it("returns the authoritative folder content", () => {
    const content = { id: 42, name: "Folder", path: "Raw/Folder" };
    expect(entityContentWithId({ entity: content })).toEqual(content);
  });

  it.each([undefined, 0, -1, Number.MAX_SAFE_INTEGER + 1, "42"])("rejects invalid returned ID %s", async (id) => {
    vi.stubGlobal("fetch", vi.fn<typeof fetch>(async () => Response.json({ item: { entity: { name: "New", id } } })));
    await expect(createModelEntityByRelPath("Model/Raw/New.json", {}, { save: false })).rejects.toThrow("valid entity ID");
  });
});
