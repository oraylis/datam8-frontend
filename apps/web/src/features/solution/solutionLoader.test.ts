import { describe, expect, it } from "vitest";
import { loadSolution } from "./solutionLoader";

describe("solutionLoader empty base collections", () => {
  it("keeps valid empty base files available after loading API wrappers", async () => {
    const payload = {
      solution: {
        schemaVersion: "2.0.0",
        basePath: "base",
        modelPath: "model",
        generatorTargets: [],
      },
      base_entities: [
        {
          source_file: "C:/sample/base/DataSourceTypes.json",
          locator: { entityType: "dataSourceTypes", folders: [], entityName: "SQLServer" },
          entity: { name: "SQLServer", dataTypeMapping: [] },
        },
      ],
      empty_base_collections: [
        { entityType: "dataSources", sourceFile: "C:/sample/base/DataSources.json" },
      ],
      model_entities: [],
      folder_entities: [],
    };
    const loaded = await loadSolution({
      kind: "uploaded-file",
      file: new File([JSON.stringify(payload)], "solution.json", { type: "application/json" }),
    });

    expect(loaded.baseEntities).toContainEqual({
      locator: "/dataSources",
      name: "DataSources",
      relPath: "base/DataSources.json",
      content: { type: "dataSources", dataSources: [] },
    });
  });
});

