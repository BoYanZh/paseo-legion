// TypeScript only. Managed Git checkouts have no local node_modules.
declare namespace LegionSDK {
  type PaseoApi = import("@getpaseo/client").PaseoApi;
  type PaseoWorkspace = import("@getpaseo/client").PaseoWorkspace;
  type PaseoWorkspaceHandle = import("@getpaseo/client").PaseoWorkspaceHandle;
  type PaseoAgentProvider = import("@getpaseo/client").PaseoAgentProvider;
  type PaseoProviderUsageResult = import("@getpaseo/client").PaseoProviderUsageResult;
}
