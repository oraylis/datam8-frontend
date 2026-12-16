import { BackendApiError } from "./backendClient";
import { readBackendErrorMessage } from "./errorMessage";
import { apiBase } from "../../config";
import { folderPathFromRelPath, modelLocatorFromRelPath } from "../../features/model/locator-utils";
import type { ModelEntityContent } from "../../features/model/model-types";

type JsonRecord = Record<string, unknown>;
type EntityResponseItem = JsonRecord;
type EntityResponsePayload = {
  item?: EntityResponseItem;
  items?: EntityResponseItem[];
  message?: string;
  detail?: string;
};

function isJsonRecord(value: unknown): value is JsonRecord {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function entityContentWithId(item: EntityResponseItem | undefined): JsonRecord & { id: number } {
  const content = item?.entity;
  if (!isJsonRecord(content) || typeof content.id !== "number" || !Number.isSafeInteger(content.id) || content.id <= 0) {
    throw new Error("The backend did not return a valid entity ID.");
  }
  return content as JsonRecord & { id: number };
}

function friendlyHttpError(status: number): string {
  if (status === 400) return "The request was invalid. Please check your input and try again.";
  if (status === 401 || status === 403) return "Access denied. Check your authentication settings.";
  if (status === 404) return "The requested resource was not found. Try reloading the solution.";
  if (status === 409) return "A conflict occurred — the item may have been modified elsewhere.";
  if (status === 422) return "The data could not be processed. Please check for validation errors.";
  if (status >= 500) return "The backend encountered an internal error. Please try again.";
  return "The request failed unexpectedly. Please try again.";
}

async function parseResponse(response: Response): Promise<EntityResponsePayload> {
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new BackendApiError(readBackendErrorMessage(payload, friendlyHttpError(response.status)), response.status);
  }
  return isJsonRecord(payload) ? payload : {};
}

async function createEntityInternal(locator: string, body: JsonRecord, opts?: { save?: boolean; sourceFile?: string }): Promise<EntityResponseItem | undefined> {
  const normalized = locator.startsWith("/") ? locator : `/${locator}`;
  const query = opts?.sourceFile !== undefined ? `?${new URLSearchParams({ sourceFile: opts.sourceFile })}` : "";
  const response = await fetch(`${apiBase}/entities${normalized}${query}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const payload = await parseResponse(response);
  if (opts?.save !== false) {
    await saveModel();
  }
  return payload?.item;
}

async function deleteEntityInternal(locator: string, opts?: { save?: boolean }): Promise<void> {
  const normalized = locator.startsWith("/") ? locator : `/${locator}`;
  const response = await fetch(`${apiBase}/entities${normalized}`, { method: "DELETE" });
  await parseResponse(response);
  if (opts?.save !== false) {
    await saveModel();
  }
}

export async function getEntities(locator = "/"): Promise<EntityResponseItem[]> {
  const normalized = locator.startsWith("/") ? locator : `/${locator}`;
  const response = await fetch(`${apiBase}/entities${normalized}`);
  const payload = await parseResponse(response);
  return Array.isArray(payload?.items) ? payload.items : [];
}

type ModelBatchPatch = {
  locator: string;
  expectedId?: number;
  patch: Pick<ModelEntityContent, "attributes" | "description" | "properties" | "sources">;
};

/** False only when an older FastAPI server has no batch route. Never replay a
 * failed or ambiguous transaction as a sequence of individual writes. */
export async function tryPatchModelBatch(items: ModelBatchPatch[]): Promise<boolean> {
  const response = await fetch(`${apiBase}/model/patch-batch`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ items }),
  });
  if (response.status === 204) return true;
  const payload = await response.json().catch(() => null);
  if (response.status === 404 && isJsonRecord(payload) &&
      Object.keys(payload).length === 1 && payload.detail === "Not Found") return false;
  const message = response.ok
    ? "Unexpected batch save response. Reload the solution to verify the changes."
    : readBackendErrorMessage(payload, friendlyHttpError(response.status));
  throw new BackendApiError(message, response.status);
}

export async function patchEntity(
  locator: string,
  patch: JsonRecord,
  opts?: { save?: boolean; replaceExtraFields?: boolean; deleteExtraFields?: string[] },
): Promise<EntityResponseItem | undefined> {
  return patchEntityInternal(locator, patch, opts ?? { save: true });
}

async function patchEntityInternal(
  locator: string,
  patch: JsonRecord,
  opts?: { save?: boolean; replaceExtraFields?: boolean; deleteExtraFields?: string[] },
): Promise<EntityResponseItem | undefined> {
  const normalized = locator.startsWith("/") ? locator : `/${locator}`;
  const params = new URLSearchParams();
  if (opts?.replaceExtraFields) params.set("replaceExtraFields", "true");
  opts?.deleteExtraFields?.forEach((name) => params.append("deleteExtraFields", name));
  const query = params.size > 0 ? `?${params.toString()}` : "";
  const response = await fetch(`${apiBase}/entities${normalized}${query}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
  const payload = await parseResponse(response);
  if (opts?.save !== false) {
    await saveModel();
  }
  return payload?.item;
}

export async function createEntity(locator: string, body: JsonRecord, opts?: { save?: boolean; sourceFile?: string }): Promise<EntityResponseItem | undefined> {
  return createEntityInternal(locator, body, opts ?? { save: true });
}

export async function deleteEntity(locator: string, opts?: { save?: boolean }): Promise<void> {
  await deleteEntityInternal(locator, opts ?? { save: true });
}

export async function moveEntities(fromLocator: string, toLocator: string): Promise<EntityResponseItem[]> {
  const response = await fetch(`${apiBase}/entities/move`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ from: fromLocator, to: toLocator }),
  });
  const payload = await parseResponse(response);
  await saveModel();
  return Array.isArray(payload?.items) ? payload.items : [];
}

export async function cloneEntity(
  fromLocator: string,
  toLocator: string,
  opts?: { save?: boolean },
): Promise<EntityResponseItem | undefined> {
  const response = await fetch(`${apiBase}/entities/clone`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ locator: fromLocator, newLocator: toLocator }),
  });
  const payload = await parseResponse(response);
  if (opts?.save !== false) {
    await saveModel();
  }
  return Array.isArray(payload?.items) ? payload.items[0] : payload?.item;
}

export async function renameEntity(
  locator: string,
  newName: string,
  opts?: { save?: boolean },
): Promise<EntityResponseItem | undefined> {
  const response = await fetch(`${apiBase}/entities/rename`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ from: locator, to: newName }),
  });
  const payload = await parseResponse(response);
  if (opts?.save !== false) {
    await saveModel();
  }
  return payload?.item;
}

export async function moveSingleEntity(
  fromLocator: string,
  toLocator: string,
  opts?: { save?: boolean },
): Promise<EntityResponseItem | undefined> {
  const response = await fetch(`${apiBase}/entities/move-single`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ from: fromLocator, to: toLocator }),
  });
  const payload = await parseResponse(response);
  if (opts?.save !== false) {
    await saveModel();
  }
  return payload?.item;
}

export async function saveModel(locator?: string): Promise<void> {
  const response = await fetch(`${apiBase}/model/save`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(locator ? { locator } : {}),
  });
  await parseResponse(response);
}

export async function createModelEntityByRelPath(relPath: string, content: JsonRecord, opts?: { save?: boolean }): Promise<ModelEntityContent & { id: number }> {
  const locator = modelLocatorFromRelPath(relPath);
  return entityContentWithId(await createEntity(locator, content, opts));
}

export async function deleteModelEntityByRelPath(relPath: string): Promise<void> {
  const locator = modelLocatorFromRelPath(relPath);
  await deleteEntity(locator);
}

export function folderLocatorFromFolderRelPath(relPath: string, modelPath: string): string {
  const folderPath = folderPathFromRelPath(relPath, modelPath);
  return folderPath ? `/folders/${folderPath}` : "/folders";
}
