exports.activate = () => ({
  getSharedConnectionsApi: (version) => {
    if (version !== 1)
      throw new Error(
        `Version ${version} of the shared connections API isn't available in this version of the MSSQL extension, which supports version 1.`,
      );
    return {
      authenticationProviderId: "mssql-shared-connections",
      onDidChangeActiveEditorConnection: () => ({ dispose: () => undefined }),
      getActiveEditorConnectionId: async () => undefined,
      getActiveDatabase: async () => undefined,
      getDatabaseForConnectionId: async () => undefined,
      connect: async () => undefined,
      disconnect: async () => undefined,
      isConnected: async () => false,
      executeSimpleQuery: async () => ({ rowCount: 0, rows: [] }),
      listDatabases: async () => [],
    };
  },
});
