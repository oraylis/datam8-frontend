import { requestBackendApi } from "../api/backendClient";

type FunctionRef = {
  modelEntityId?: number | string;
  stepNo?: number | string;
  name?: string;
};

function functionRefPath(payload: FunctionRef): string | null {
  const modelEntityId = `${payload.modelEntityId ?? ""}`.trim();
  if (!modelEntityId) return null;
  const stepOrName = `${payload.stepNo ?? payload.name ?? ""}`.trim();
  if (!stepOrName) return null;
  return `/functions/${encodeURIComponent(modelEntityId)}/${encodeURIComponent(stepOrName)}`;
}

export async function readFunctionSource(payload: FunctionRef): Promise<string> {
  const apiPath = functionRefPath(payload);
  if (apiPath) {
    const json = await requestBackendApi<{ item?: Record<string, unknown> }>(apiPath);
    const item = json.item;
    if (typeof item?.sourceCode === "string") return item.sourceCode;
    if (typeof item?.source_code === "string") return item.source_code;
    return "";
  }

  throw new Error("Function read requires a model entity ID and transformation step.");
}

export async function createFunctionSource(payload: FunctionRef & { source: string }): Promise<void> {
  const modelEntityId = `${payload.modelEntityId ?? ""}`.trim();
  const stepNo = Number(payload.stepNo);
  if (!modelEntityId || !Number.isInteger(stepNo) || stepNo < 1) {
    throw new Error("Function create requires a model entity ID and transformation step.");
  }
  if (!payload.name?.trim()) throw new Error("Function create requires a transformation name.");
  await requestBackendApi(`/functions/${encodeURIComponent(modelEntityId)}`, {
    method: "POST",
    body: {
      stepNo,
      name: payload.name,
      source: payload.source,
      sourceCode: "",
    },
  });
}

export async function saveFunctionSource(payload: FunctionRef & { content: string }): Promise<void> {
  const apiPath = functionRefPath(payload);
  if (apiPath) {
    await requestBackendApi(apiPath, { method: "POST", body: { sourceCode: payload.content } });
    return;
  }
  throw new Error("Function update requires a model entity ID and transformation step.");
}

export async function renameFunctionSource(payload: FunctionRef & { toSource: string }): Promise<void> {
  const apiPath = functionRefPath(payload);
  if (apiPath) {
    await requestBackendApi(`${apiPath}/move`, { method: "POST", body: { newPath: payload.toSource } });
    return;
  }
  throw new Error("Function move requires the Generator Function API.");
}

export async function deleteFunctionSource(payload: FunctionRef): Promise<void> {
  const apiPath = functionRefPath(payload);
  if (!apiPath) throw new Error("Function delete requires a model entity ID and transformation step.");
  await requestBackendApi(apiPath, { method: "DELETE" });
}
