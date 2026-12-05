import * as vscode from "vscode";

/**
 * Version 1 of the mssql shared connections API
 * (`IExtension.getSharedConnectionsApi(1)`).
 *
 * Every method takes the access token of a session from
 * `authenticationProviderId` as its first argument. Tokens expire after one
 * hour, so a fresh session is requested for each use instead of caching the
 * token. Methods that take a connection URI accept only URIs that `connect`
 * returned for the same session.
 */
export interface SharedConnectionsApi {
  readonly authenticationProviderId: string;
  readonly onDidChangeActiveEditorConnection: vscode.Event<void>;
  getActiveEditorConnectionId(accessToken: string): Promise<string | undefined>;
  getActiveDatabase(accessToken: string): Promise<string | undefined>;
  getDatabaseForConnectionId(
    accessToken: string,
    connectionId: string,
  ): Promise<string | undefined>;
  connect(
    accessToken: string,
    connectionId: string,
    database?: string,
  ): Promise<string>;
  disconnect(accessToken: string, connectionUri: string): Promise<void>;
  isConnected(accessToken: string, connectionUri: string): Promise<boolean>;
  executeSimpleQuery(
    accessToken: string,
    connectionUri: string,
    queryString: string,
  ): Promise<unknown>;
  listDatabases(accessToken: string, connectionUri: string): Promise<string[]>;
}
export interface MssqlExtensionApi {
  readonly sharedConnections: SharedConnectionsApi;
}

let apiExtension: vscode.Extension<unknown> | undefined;
let apiPromise: Promise<MssqlExtensionApi | undefined> | undefined;

function isSharedConnections(value: unknown): value is SharedConnectionsApi {
  if (typeof value !== "object" || value === null) return false;
  const api = value as Record<string, unknown>;
  return (
    typeof api["authenticationProviderId"] === "string" &&
    [
      "getActiveEditorConnectionId",
      "getActiveDatabase",
      "getDatabaseForConnectionId",
      "connect",
      "disconnect",
      "isConnected",
      "executeSimpleQuery",
      "listDatabases",
    ].every((name) => typeof api[name] === "function") &&
    ["onDidChangeActiveEditorConnection"].every((name) => {
      const member = api[name];
      return typeof member === "function" || typeof member === "object";
    })
  );
}

export async function getMssqlApi(): Promise<MssqlExtensionApi | undefined> {
  const extension = vscode.extensions.getExtension<unknown>("ms-mssql.mssql");
  if (!extension) {
    apiExtension = undefined;
    apiPromise = undefined;
    return undefined;
  }
  if (extension !== apiExtension) {
    apiExtension = extension;
    apiPromise = undefined;
  }
  if (apiPromise) return apiPromise;
  const pending = acquireApi(extension);
  apiPromise = pending;
  try {
    const api = await pending;
    if (!api && apiPromise === pending) apiPromise = undefined;
    return api;
  } catch (error) {
    if (apiPromise === pending) apiPromise = undefined;
    throw error;
  }
}

async function acquireApi(
  extension: vscode.Extension<unknown>,
): Promise<MssqlExtensionApi | undefined> {
  const exported: unknown = extension.isActive
    ? extension.exports
    : await extension.activate();
  if (typeof exported !== "object" || exported === null) return undefined;
  const getSharedConnectionsApi = (exported as Record<string, unknown>)[
    "getSharedConnectionsApi"
  ];
  if (typeof getSharedConnectionsApi !== "function") return undefined;
  const sharedConnections = (
    getSharedConnectionsApi as (version: number) => unknown
  )(1);
  return isSharedConnections(sharedConnections)
    ? { sharedConnections }
    : undefined;
}

/**
 * Requests a fresh session from the mssql shared connections authentication
 * provider. The first use asks the user to allow Query Puppy to use their SQL
 * Server connections; later requests return a new token without prompting.
 * Declining leaves the session undefined.
 */
export async function requestSharedConnectionsSession(
  authenticationProviderId: string,
): Promise<vscode.AuthenticationSession | undefined> {
  return vscode.authentication.getSession(authenticationProviderId, [], {
    createIfNone: true,
  });
}
