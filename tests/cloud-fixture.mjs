// UI 专用的隔离 Cloud 响应，不创建真实云资源、不保存系统凭据。
const clusterId = "22222222-2222-4222-8222-222222222222";
const packageId = "33333333-3333-4333-8333-333333333333";
const clusters = new Map(), keys = new Map(), roles = new Map(), invites = new Map(), managementKeys = new Map();
export const cloudFixtureLog = [];

/** 每个测试账户持有独立资源，便于核对账户切换不会混用结果。 */
export function cloudFixture(request) {
  const account = request.account, operation = request.operation, parameters = request.parameters ?? {};
  if (!clusters.has(account)) clusters.set(account, [
    { id: clusterId, accountId: account, name: `qa-${account.slice(0, 4)}-east`, cloudProviderId: "aws", cloudProviderRegionId: "eu-central-1", configuration: { numberOfNodes: 1, packageId, version: "v1.20.2", allowedIpSourceRanges: ["192.0.2.0/24"] }, state: { phase: "CLUSTER_PHASE_HEALTHY", nodesUp: 1, endpoint: { url: "https://fixture.cloud.qdrant.io", restPort: 6333, grpcPort: 6334 } } },
    { id: "66666666-6666-4666-8666-666666666666", accountId: account, name: `qa-${account.slice(0, 4)}-west`, cloudProviderId: "gcp", cloudProviderRegionId: "europe-west1", configuration: { numberOfNodes: 3, packageId, version: "v1.20.2" }, state: { phase: "CLUSTER_PHASE_HEALTHY", nodesUp: 3, endpoint: { url: "https://second-fixture.cloud.qdrant.io", restPort: 8443, grpcPort: 8444 } } },
  ]);
  if (!keys.has(account)) keys.set(account, []);
  if (!roles.has(account)) roles.set(account, [{ id: "44444444-4444-4444-8444-444444444444", name: "Account owner", roleType: "ROLE_TYPE_SYSTEM", permissions: [{ value: "read:clusters", category: "Cluster" }] }]);
  if (!invites.has(account)) invites.set(account, []);
  if (!managementKeys.has(account)) managementKeys.set(account, []);
  const body = request.body ? JSON.parse(request.body) : undefined;
  cloudFixtureLog.push({ account, operation, resource: request.resource, parameters, body });
  let value;
  if (operation === "cloudClusters") value = { items: clusters.get(account) };
  else if (operation === "cloudProviders") value = { items: [{ id: "aws", name: "Amazon Web Services", available: true }, { id: "gcp", name: "Google Cloud", available: true }] };
  else if (operation === "cloudRegions") value = { items: [{ id: parameters.cloudProviderId === "gcp" ? "europe-west1" : "eu-central-1", name: "Europe", available: true }] };
  else if (operation === "cloudPackages") value = { items: [{ id: packageId, name: "free2", type: "free", resourceConfiguration: { ram: "1GiB", cpu: "1000m", disk: "4GiB" }, currency: "USD", unitIntPricePerHour: 0 }] };
  else if (operation === "cloudReleases") value = { items: [{ version: "v1.20.2" }, { version: "v1.20.1" }] };
  else if (operation === "cloudQuote") value = { currency: "USD", originalPricePerHour: 0, discountedPricePerHour: 0 };
  else if (operation === "cloudDownscaleRisk") value = { downscaleRisks: [{ status: "CLUSTER_DOWNSCALE_RISK_STATUS_NO_RISK" }] };
  else if (operation === "cloudCreateCluster") { const cluster = { ...body.cluster, id: crypto.randomUUID(), state: { phase: "CLUSTER_PHASE_CREATING", nodesUp: 0 } }; clusters.get(account).push(cluster); value = { cluster }; }
  else if (operation === "cloudUpdateCluster") { const cluster = clusters.get(account).find((item) => item.id === request.resource); Object.assign(cluster, { name: body.cluster.name, configuration: { ...cluster.configuration, ...body.cluster.configuration } }); value = { cluster }; }
  else if (operation === "cloudDeleteCluster") { clusters.set(account, clusters.get(account).filter((item) => item.id !== request.resource)); value = {}; }
  else if (operation === "cloudDatabaseKeys") value = { items: keys.get(account).filter((key) => !parameters.clusterId || key.clusterId === parameters.clusterId).map(({ key, ...metadata }) => metadata) };
  else if (operation === "cloudCreateDatabaseKey") { const key = { ...body.databaseApiKey, id: crypto.randomUUID(), key: "fixture-only-not-a-real-key", postfix: "fixture", createdAt: new Date().toISOString() }; keys.get(account).push(key); value = { databaseApiKey: key }; }
  else if (operation === "cloudDeleteDatabaseKey") { keys.set(account, keys.get(account).filter((key) => key.id !== request.resource)); value = {}; }
  else if (["cloudRestart", "cloudSuspend", "cloudResume"].includes(operation)) value = {};
  else if (operation === "cloudRoles") value = { items: roles.get(account) };
  else if (operation === "cloudPermissions") value = { permissions: [{ value: "read:clusters", category: "Cluster" }, { value: "write:clusters", category: "Cluster" }, { value: "read:billing", category: "Billing" }] };
  else if (operation === "cloudMembers") value = { items: [{ accountMember: { id: "55555555-5555-4555-8555-555555555555", email: "owner@example.test" }, isOwner: true }] };
  else if (operation === "cloudUserRoles") value = { roles: roles.get(account).filter((role) => role.roleType === "ROLE_TYPE_SYSTEM") };
  else if (operation === "cloudAssignRoles") value = {};
  else if (operation === "cloudInvites") value = { items: invites.get(account) };
  else if (operation === "cloudCreateInvite") { const invite = { ...body.accountInvite, id: crypto.randomUUID(), status: "ACCOUNT_INVITE_STATUS_PENDING" }; invites.get(account).push(invite); value = { accountInvite: invite }; }
  else if (operation === "cloudDeleteInvite") { invites.set(account, invites.get(account).filter((item) => item.id !== request.resource)); value = {}; }
  else if (operation === "cloudCreateRole") { const role = { ...body.role, id: crypto.randomUUID() }; roles.get(account).push(role); value = { role }; }
  else if (operation === "cloudUpdateRole") { const index = roles.get(account).findIndex((item) => item.id === request.resource); roles.get(account)[index] = body.role; value = { role: body.role }; }
  else if (operation === "cloudDeleteRole") { roles.set(account, roles.get(account).filter((item) => item.id !== request.resource)); value = {}; }
  else if (operation === "cloudManagementKeys") value = { items: managementKeys.get(account).map(({ key, ...item }) => item) };
  else if (operation === "cloudCreateManagementKey") { const managementKey = { id: crypto.randomUUID(), prefix: "fixture", key: "fixture-only-management-key", createdAt: new Date().toISOString() }; managementKeys.get(account).push(managementKey); value = { managementKey }; }
  else if (operation === "cloudDeleteManagementKey") { managementKeys.set(account, managementKeys.get(account).filter((item) => item.id !== request.resource)); value = {}; }
  else if (operation === "cloudUsageMetrics") value = Object.fromEntries(["cpu", "ram", "disk", "rps", "latency"].map((key, k) => [key, Array.from({ length: 30 }, (_, i) => ({ timestamp: new Date(Date.now() - (29 - i) * 120000).toISOString(), value: (k + 1) * (20 + Math.sin(i / 3) * 8) }))]));
  else if (operation === "cloudLogs" || operation === "cloudEvents") value = { items: Array.from({ length: 45 }, (_, i) => ({ timestamp: new Date(Date.now() - i * 60000).toISOString(), message: `Fixture event ${i}: optimization completed` })) };
  else if (operation === "cloudAlerts") value = { alerts: [{ id: "fixture-alert", title: "Memory usage", description: "Fixture warning", severity: "CLUSTER_ALERT_SEVERITY_WARNING", state: "CLUSTER_ALERT_STATE_RESOLVED", lastFiringAt: new Date().toISOString() }] };
  else if (operation === "cloudInvoices") value = { items: [{ id: "fixture-invoice", number: "INV-001", totalAmount: "9223372036854775807", amountDue: "0", status: "INVOICE_STATUS_PAID", createdAt: "2026-12-01T03:00:00Z" }] };
  else if (operation === "cloudDiscounts") value = { items: [{ name: "Percentage discount", percentage: { value: 12.5 }, validFrom: "2026-01-01T00:00:00Z", validUntil: "2027-01-01T00:00:00Z" }, { name: "Fixed discount", fixed: { value: 25, currency: "EUR" }, validFrom: "2026-01-01T00:00:00Z", validUntil: "2027-01-01T00:00:00Z" }] };
  else if (operation === "cloudCreditContracts") value = { items: [{ id: "fixture-credit", totalAmount: 1234.56789, currency: "USD", usedAmount: 234.5, remainingAmount: 1000.06789, activeFrom: "2026-01-01T00:00:00Z", activeTo: "2027-01-01T00:00:00Z" }], consumptionHistory: [{ year: 2026, month: 11, amount: 234.5, currency: "USD" }] };
  else if (operation === "cloudCommitments") value = { items: [{ id: "fixture-commitment", totalAmount: 9999.25, currency: "EUR", usedAmount: 123.5, remainingAmount: 9875.75, activeFrom: "2026-01-01T00:00:00Z", activeTo: "2027-01-01T00:00:00Z" }] };
  else if (["cloudBackups", "cloudSchedules", "cloudRestores"].includes(operation)) value = { items: [] };
  else throw new Error(`Cloud fixture does not implement ${operation}`);
  return { status: 200, elapsedMs: 1, body: JSON.stringify(value) };
}
