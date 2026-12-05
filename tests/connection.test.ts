import assert from "node:assert/strict";
import test from "node:test";
import { MssqlConnectionSharingAdapter } from "../src/mssql/ConnectionSharingAdapter.js";
import type {
  MssqlExtensionApi,
  SharedConnectionsApi,
} from "../src/mssql/MssqlApi.js";

const ACCESS_TOKEN = "access-token-1";

function sharingApi(
  overrides: Partial<SharedConnectionsApi> = {},
): SharedConnectionsApi {
  return {
    authenticationProviderId: "mssql-shared-connections",
    onDidChangeActiveEditorConnection: (() => ({
      dispose: () => undefined,
    })) as SharedConnectionsApi["onDidChangeActiveEditorConnection"],
    getActiveEditorConnectionId: async () => "connection-1",
    getActiveDatabase: async () => "ERP",
    getDatabaseForConnectionId: async () => undefined,
    connect: async () => "uri",
    disconnect: async () => undefined,
    isConnected: async () => true,
    executeSimpleQuery: async () => ({ rowCount: 0, rows: [] }),
    listDatabases: async () => ["ERP"],
    ...overrides,
  };
}

function mssqlApi(api: SharedConnectionsApi): MssqlExtensionApi {
  return { sharedConnections: api };
}

function grantedSession() {
  return async () => ({ accessToken: ACCESS_TOKEN });
}

function declinedSession() {
  return async () => undefined;
}

test("contract: connection sharing reuses one transient URI without owning credentials", async () => {
  const calls: string[] = [];
  const api = sharingApi({
    getActiveEditorConnectionId: async (token) => {
      calls.push(`active:${token}`);
      return "connection-1";
    },
    connect: async (token, connection, database) => {
      calls.push(`connect:${token}:${connection}:${database}`);
      return "uri";
    },
    disconnect: async (token, uri) => {
      calls.push(`disconnect:${token}:${uri}`);
    },
    executeSimpleQuery: async (token, uri, sql) => {
      calls.push(`query:${token}:${uri}:${sql}`);
      return { rowCount: 0, rows: [] };
    },
  });
  const adapter = new MssqlConnectionSharingAdapter(
    async () => mssqlApi(api),
    grantedSession(),
  );
  const active = await adapter.active();
  assert.deepEqual(active, {
    connectionIdentity: "connection-1",
    database: "ERP",
  });
  await adapter.executeMetadataQueries(active!, ["SELECT 1", "SELECT 2"]);
  assert.deepEqual(calls, [
    `active:${ACCESS_TOKEN}`,
    `connect:${ACCESS_TOKEN}:connection-1:ERP`,
    `query:${ACCESS_TOKEN}:uri:SELECT 1`,
    `query:${ACCESS_TOKEN}:uri:SELECT 2`,
    `disconnect:${ACCESS_TOKEN}:uri`,
  ]);
});

test("contract: database enumeration is exposed through the backend contract", async () => {
  const calls: string[] = [];
  const api = sharingApi({
    connect: async (token, connection, database) => {
      calls.push(`connect:${token}:${connection}:${database}`);
      return "uri";
    },
    listDatabases: async (token, uri) => {
      calls.push(`list:${token}:${uri}`);
      return ["ERP", "Reporting"];
    },
    disconnect: async (token, uri) => {
      calls.push(`disconnect:${token}:${uri}`);
    },
  });
  const adapter = new MssqlConnectionSharingAdapter(
    async () => mssqlApi(api),
    grantedSession(),
  );
  assert.deepEqual(
    await adapter.listDatabases({
      connectionIdentity: "connection-1",
      database: "ERP",
    }),
    ["ERP", "Reporting"],
  );
  assert.deepEqual(calls, [
    `connect:${ACCESS_TOKEN}:connection-1:ERP`,
    `list:${ACCESS_TOKEN}:uri`,
    `disconnect:${ACCESS_TOKEN}:uri`,
  ]);
});

test("contract: mssql active database fallback maps to neutral active context", async () => {
  const api = sharingApi({
    getActiveDatabase: async () => undefined,
    getDatabaseForConnectionId: async (_token, connection) =>
      connection === "connection-1" ? "ERP" : undefined,
  });
  const adapter = new MssqlConnectionSharingAdapter(
    async () => mssqlApi(api),
    grantedSession(),
  );
  assert.deepEqual(await adapter.active(), {
    connectionIdentity: "connection-1",
    database: "ERP",
  });
});

test("contract: missing mssql active context remains an undefined neutral context", async () => {
  const missingConnection = new MssqlConnectionSharingAdapter(
    async () =>
      mssqlApi(
        sharingApi({
          getActiveEditorConnectionId: async () => undefined,
        }),
      ),
    grantedSession(),
  );
  assert.equal(await missingConnection.active(), undefined);

  const missingDatabase = new MssqlConnectionSharingAdapter(
    async () =>
      mssqlApi(
        sharingApi({
          getActiveDatabase: async () => undefined,
          getDatabaseForConnectionId: async () => undefined,
        }),
      ),
    grantedSession(),
  );
  assert.equal(await missingDatabase.active(), undefined);
});

test("contract: concurrent active-context callers coalesce one lookup", async () => {
  let release: (() => void) | undefined;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  let activeIdCalls = 0;
  let activeDatabaseCalls = 0;
  const api = sharingApi({
    getActiveEditorConnectionId: async () => {
      activeIdCalls++;
      await blocked;
      return "connection-1";
    },
    getActiveDatabase: async () => {
      activeDatabaseCalls++;
      return "ERP";
    },
  });
  const service = new MssqlConnectionSharingAdapter(
    async () => mssqlApi(api),
    grantedSession(),
  );
  const requests = Array.from({ length: 25 }, () => service.active());
  release!();
  assert.deepEqual(
    await Promise.all(requests),
    Array.from({ length: 25 }, () => ({
      connectionIdentity: "connection-1",
      database: "ERP",
    })),
  );
  assert.equal(activeIdCalls, 1);
  assert.equal(activeDatabaseCalls, 1);
});

test("contract: mssql API is reused while active connection context stays dynamic", async () => {
  let apiRequests = 0;
  let connectionId = "connection-1";
  let database = "ERP";
  const api = sharingApi({
    getActiveEditorConnectionId: async () => connectionId,
    getActiveDatabase: async () => database,
  });
  const service = new MssqlConnectionSharingAdapter(async () => {
    apiRequests++;
    return mssqlApi(api);
  }, grantedSession());

  assert.deepEqual(await service.active(), {
    connectionIdentity: "connection-1",
    database: "ERP",
  });
  connectionId = "connection-2";
  database = "Reporting";
  assert.deepEqual(await service.active(), {
    connectionIdentity: "connection-2",
    database: "Reporting",
  });
  assert.equal(apiRequests, 1);
});

test("failed mssql API acquisition does not wedge a later retry", async () => {
  let attempts = 0;
  const api = mssqlApi(sharingApi());
  const service = new MssqlConnectionSharingAdapter(async () => {
    attempts++;
    if (attempts === 1) throw new Error("activation failed");
    return api;
  }, grantedSession());

  await assert.rejects(service.active(), /activation failed/);
  assert.deepEqual(await service.active(), {
    connectionIdentity: "connection-1",
    database: "ERP",
  });
  assert.equal(attempts, 2);
});

test("temporarily unavailable mssql API does not become a cached failure", async () => {
  let attempts = 0;
  const api = mssqlApi(sharingApi());
  const service = new MssqlConnectionSharingAdapter(async () => {
    attempts++;
    return attempts === 1 ? undefined : api;
  }, grantedSession());

  assert.equal(await service.active(), undefined);
  assert.deepEqual(await service.active(), {
    connectionIdentity: "connection-1",
    database: "ERP",
  });
  assert.equal(attempts, 2);
});

test("failed active-context lookup remains retryable", async () => {
  let attempts = 0;
  const api = sharingApi({
    getActiveEditorConnectionId: async () => {
      attempts++;
      if (attempts === 1) throw new Error("permission unavailable");
      return "connection-1";
    },
  });
  const service = new MssqlConnectionSharingAdapter(
    async () => mssqlApi(api),
    grantedSession(),
  );

  await assert.rejects(service.active(), /permission unavailable/);
  assert.deepEqual(await service.active(), {
    connectionIdentity: "connection-1",
    database: "ERP",
  });
  assert.equal(attempts, 2);
});

test("contract: a declined shared-connections session keeps active context undefined", async () => {
  const service = new MssqlConnectionSharingAdapter(
    async () => mssqlApi(sharingApi()),
    declinedSession(),
  );
  await assert.rejects(service.active(), /not granted/);
});

test("contract: metadata execution fails closed without a granted session", async () => {
  const service = new MssqlConnectionSharingAdapter(
    async () => mssqlApi(sharingApi()),
    declinedSession(),
  );
  await assert.rejects(
    service.executeMetadataQueries(
      { connectionIdentity: "connection-1", database: "ERP" },
      ["SELECT 1"],
    ),
    /not granted/,
  );
});
