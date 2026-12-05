import type {
  ActiveConnectionContext,
  ConnectionContextResolver,
  MetadataBackend,
  MetadataQueryResult,
} from "../backend/MetadataBackend.js";
import type { MssqlExtensionApi, SharedConnectionsApi } from "./MssqlApi.js";
import { validateSimpleExecuteResult } from "./SimpleExecuteResult.js";

const acquireMssqlApi = async (): Promise<MssqlExtensionApi | undefined> =>
  (await import("./MssqlApi.js")).getMssqlApi();

const requestSharedConnectionsSession = async (
  authenticationProviderId: string,
): Promise<{ accessToken: string } | undefined> =>
  (await import("./MssqlApi.js")).requestSharedConnectionsSession(
    authenticationProviderId,
  );

export class MssqlConnectionSharingAdapter
  implements ConnectionContextResolver, MetadataBackend
{
  private sharingApi: SharedConnectionsApi | undefined;
  private sharingRequest: Promise<SharedConnectionsApi | undefined> | undefined;
  private activeRequest:
    Promise<ActiveConnectionContext | undefined> | undefined;

  constructor(
    private readonly getApi: () => Promise<
      MssqlExtensionApi | undefined
    > = acquireMssqlApi,
    private readonly getSession: (
      authenticationProviderId: string,
    ) => Promise<
      { accessToken: string } | undefined
    > = requestSharedConnectionsSession,
  ) {}

  async active(): Promise<ActiveConnectionContext | undefined> {
    if (this.activeRequest) return this.activeRequest;
    const pending = this.resolveActive();
    this.activeRequest = pending;
    try {
      return await pending;
    } finally {
      if (this.activeRequest === pending) this.activeRequest = undefined;
    }
  }

  async executeMetadataQueries(
    connection: ActiveConnectionContext,
    sqlStatements: readonly string[],
  ): Promise<readonly MetadataQueryResult[]> {
    if (sqlStatements.length === 0) return [];
    const sharing = await this.sharing();
    if (!sharing)
      throw new Error("Microsoft mssql connection sharing is unavailable.");
    const accessToken = await this.accessToken(sharing);
    const uri = await this.connect(sharing, accessToken, connection);
    try {
      if (!(await sharing.isConnected(accessToken, uri)))
        throw new Error("The shared mssql connection is not connected.");
      const results: MetadataQueryResult[] = [];
      for (const sql of sqlStatements)
        results.push(
          validateSimpleExecuteResult(
            await sharing.executeSimpleQuery(accessToken, uri, sql),
          ),
        );
      return results;
    } finally {
      await sharing.disconnect(accessToken, uri);
    }
  }

  async available(): Promise<boolean> {
    return (await this.sharing()) !== undefined;
  }

  async listDatabases(
    connection: ActiveConnectionContext,
  ): Promise<readonly string[]> {
    const sharing = await this.sharing();
    if (!sharing)
      throw new Error("Microsoft mssql connection sharing is unavailable.");
    const accessToken = await this.accessToken(sharing);
    const uri = await this.connect(sharing, accessToken, connection);
    try {
      if (!(await sharing.isConnected(accessToken, uri)))
        throw new Error("The shared mssql connection is not connected.");
      const databases = await sharing.listDatabases(accessToken, uri);
      if (
        !Array.isArray(databases) ||
        databases.some((database) => typeof database !== "string")
      )
        throw new Error(
          "mssql listDatabases returned an unsupported result shape.",
        );
      return databases;
    } finally {
      await sharing.disconnect(accessToken, uri);
    }
  }

  private async connect(
    sharing: SharedConnectionsApi,
    accessToken: string,
    connection: ActiveConnectionContext,
  ): Promise<string> {
    const uri = await sharing.connect(
      accessToken,
      connection.connectionIdentity,
      connection.database,
    );
    if (!uri) throw new Error("mssql did not provide a shared connection URI.");
    return uri;
  }

  private async resolveActive(): Promise<ActiveConnectionContext | undefined> {
    const sharing = await this.sharing();
    if (!sharing) return undefined;
    const accessToken = await this.accessToken(sharing);
    const connectionId = await sharing.getActiveEditorConnectionId(accessToken);
    if (!connectionId) return undefined;
    const database =
      (await sharing.getActiveDatabase(accessToken)) ??
      (await sharing.getDatabaseForConnectionId(accessToken, connectionId));
    return database
      ? {
          connectionIdentity: connectionId,
          database,
        }
      : undefined;
  }

  private async accessToken(sharing: SharedConnectionsApi): Promise<string> {
    const session = await this.getSession(sharing.authenticationProviderId);
    if (!session)
      throw new Error(
        "The user has not granted Query Puppy access to shared mssql connections.",
      );
    return session.accessToken;
  }

  private async sharing(): Promise<SharedConnectionsApi | undefined> {
    if (this.sharingApi) return this.sharingApi;
    if (this.sharingRequest) return this.sharingRequest;
    const pending = this.getApi().then((api) => api?.sharedConnections);
    this.sharingRequest = pending;
    try {
      const sharing = await pending;
      if (sharing) this.sharingApi = sharing;
      return sharing;
    } finally {
      if (this.sharingRequest === pending) this.sharingRequest = undefined;
    }
  }
}
