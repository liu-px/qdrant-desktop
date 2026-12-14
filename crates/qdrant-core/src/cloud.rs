//! Qdrant Cloud 管理 API。管理密钥只发送给官方管理端点。

use std::{collections::BTreeMap, time::{Duration, Instant}};

use reqwest::{Client, Method, header};
use serde::Deserialize;
use uuid::Uuid;

use crate::{AppError, ErrorCode, Response};

/// 管理 API 的固定 HTTPS 服务地址。
const CLOUD_ORIGIN: &str = "https://api.cloud.qdrant.io";

/// 已接入界面的 Cloud 公共管理操作。
#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CloudOperation {
    /// 列出账户中的集群。
    CloudClusters,
    /// 读取指定集群的配置和状态。
    CloudCluster,
    /// 为集群提交滚动重启。
    CloudRestart,
    /// 暂停集群实例运行。
    CloudSuspend,
    /// 恢复已暂停的集群。
    CloudResume,
    /// 查看可以用于集群升级的版本。
    CloudReleases,
    /// 查看集群最近事件。
    CloudEvents,
    /// 列出已有云备份。
    CloudBackups,
    /// 为集群启动手动备份。
    CloudCreateBackup,
    /// 恢复备份到其原始集群。
    CloudRestoreBackup,
    /// 删除选中的备份。
    CloudDeleteBackup,
    /// 列出已提交的备份恢复任务。
    CloudRestores,
    /// 列出周期备份的计划。
    CloudSchedules,
    /// 创建周期备份计划。
    CloudCreateSchedule,
    /// 更新指定的备份计划。
    CloudUpdateSchedule,
    /// 删除指定备份计划。
    CloudDeleteSchedule,
    /// 读取指定集群的监控摘要。
    CloudMetrics,
    /// 获取指定集群的近期日志。
    CloudLogs,
    /// 获取指定集群的告警。
    CloudAlerts,
    /// 创建集群。
    CloudCreateCluster,
    /// 调整集群资源、配置或版本。
    CloudUpdateCluster,
    /// 删除集群。
    CloudDeleteCluster,
    /// 评估缩容目标套餐风险。
    CloudDownscaleRisk,
    /// 账户可用云平台。
    CloudProviders,
    /// 指定云平台的可用地区。
    CloudRegions,
    /// 账户可用节点套餐。
    CloudPackages,
    /// 存储性能层级。
    CloudStorageTiers,
    /// 计算集群报价，不创建资源。
    CloudQuote,
    /// 列出数据库密钥。
    CloudDatabaseKeys,
    /// 创建细粒度数据库密钥。
    CloudCreateDatabaseKey,
    /// 删除数据库密钥。
    CloudDeleteDatabaseKey,
    /// 当前账户详细信息。
    CloudAccount,
    /// 账户成员。
    CloudMembers,
    /// 移除账户成员。
    CloudDeleteMember,
    /// 账户邀请。
    CloudInvites,
    /// 创建账户邀请。
    CloudCreateInvite,
    /// 撤销邀请。
    CloudDeleteInvite,
    /// 账户权限目录。
    CloudPermissions,
    /// 当前调用方的有效权限。
    CloudEffectivePermissions,
    /// 账户角色。
    CloudRoles,
    /// 创建自定义角色。
    CloudCreateRole,
    /// 更新角色。
    CloudUpdateRole,
    /// 删除角色。
    CloudDeleteRole,
    /// 成员当前角色。
    CloudUserRoles,
    /// 为成员分配角色。
    CloudAssignRoles,
    /// 管理密钥清单。
    CloudManagementKeys,
    /// 创建管理密钥。
    CloudCreateManagementKey,
    /// 撤销管理密钥。
    CloudDeleteManagementKey,
    /// 账户账单。
    CloudInvoices,
    /// 账户优惠。
    CloudDiscounts,
    /// 额度合同。
    CloudCreditContracts,
    /// 已有消费承诺。
    CloudCommitments,
    /// 集群 CPU、内存、磁盘、请求与延迟时间序列。
    CloudUsageMetrics,
}

/// 发给管理 API 的操作参数。凭据由桌面命令单独查找。
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudRequest {
    /// Cloud 控制台报告的账户 UUID。
    pub account: Uuid,
    /// 可在工作台直接执行的管理操作。
    pub operation: CloudOperation,
    /// 当前操作使用的集群、备份或备份计划 UUID。
    pub resource: Option<Uuid>,
    /// 传给 Cloud API 的可选 JSON 正文。
    pub body: Option<String>,
    /// 经过 URL 编码的查询参数与平台选择；旧请求可以省略。
    #[serde(default)]
    pub parameters: BTreeMap<String, String>,
}

/// 共享管理 API 的 HTTP 连接池，无默认凭据，也不会跟随重定向。
pub struct CloudClient {
    /// 与 Cloud 控制平面通信的 HTTPS 客户端。
    http: Client,
}

impl CloudClient {
    /// 初始化可复用的 Cloud 客户端，连接超时 8 秒，单次请求总超时 30 秒。
    pub fn new() -> Result<Self, AppError> {
        let http = Client::builder()
            .connect_timeout(Duration::from_secs(8))
            .timeout(Duration::from_secs(30))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|error| AppError::transport(error, false))?;
        Ok(Self { http })
    }

    /// 调用管理端点。仅当参数合法时发送请求，服务端拒绝时返回错误分类和响应。
    pub async fn execute(&self, request: CloudRequest, key: &str) -> Result<Response, AppError> {
        let (method, path) = request.route()?;
        let mutation = method != Method::GET && !matches!(request.operation, CloudOperation::CloudQuote);
        if key.is_empty() {
            return Err(AppError::new(
                ErrorCode::Unauthorized,
                "Cloud Management Key is required",
            ));
        }
        let mut auth = header::HeaderValue::from_str(&format!("apikey {key}")).map_err(|_| {
            AppError::new(
                ErrorCode::InvalidInput,
                "invalid Cloud Management Key format",
            )
        })?;
        auth.set_sensitive(true);
        let mut builder = self
            .http
            .request(method, format!("{CLOUD_ORIGIN}{path}"))
            .header(header::AUTHORIZATION, auth);
        if let Some(body) = request.body {
            serde_json::from_str::<serde_json::Value>(&body)
                .map_err(|error| AppError::new(ErrorCode::InvalidInput, error.to_string()))?;
            builder = builder
                .header(header::CONTENT_TYPE, "application/json")
                .body(body);
        }
        let started = Instant::now();
        let response = builder
            .send()
            .await
            .map_err(|error| AppError::transport(error, mutation))?;
        let status = response.status();
        let body = response
            .text()
            .await
            .map_err(|error| AppError::transport(error, mutation))?;
        if !status.is_success() {
            let detail: String = body.chars().take(4096).collect();
            let code = match status.as_u16() {
                400 | 422 => ErrorCode::InvalidInput,
                401 | 403 => ErrorCode::Unauthorized,
                404 => ErrorCode::NotFound,
                408 | 504 => ErrorCode::Timeout,
                _ => ErrorCode::Server,
            };
            let mut error = AppError::new(code, format!("HTTP {}: {detail}", status.as_u16()));
            error.outcome_unknown =
                mutation && (status.is_server_error() || code == ErrorCode::Timeout);
            return Err(error);
        }
        Ok(Response {
            status: status.as_u16(),
            elapsed_ms: started.elapsed().as_millis() as u64,
            body,
        })
    }
}

impl CloudRequest {
    /// 将固定操作和 UUID 拼成文档规定的路径。路径从不接受外部 URL。
    fn route(&self) -> Result<(Method, String), AppError> {
        use CloudOperation::*;
        let account = self.account;
        let clusters = format!("/api/cluster/v1/accounts/{account}/clusters");
        let backup = format!("/api/cluster/backup/v1/accounts/{account}");
        let auth = format!("/api/cluster/auth/v2/accounts/{account}/database-api-keys");
        let iam = format!("/api/iam/v1/accounts/{account}");
        let accounts = format!("/api/account/v1/accounts/{account}");
        let management = format!("/api/auth/v1/accounts/{account}/management-keys");
        let billing = format!("/api/billing/v1/accounts/{account}");
        let resource = || {
            self.resource
                .ok_or_else(|| AppError::new(ErrorCode::InvalidInput, "resource ID is required"))
        };
        let monitoring =
            || resource().map(|id| format!("/api/monitoring/v1/accounts/{account}/cluster/{id}"));
        let (method, mut path) = match self.operation {
            CloudClusters => (Method::GET, clusters),
            CloudCluster => (Method::GET, format!("{clusters}/{}", resource()?)),
            CloudRestart => (Method::POST, format!("{clusters}/{}/restart", resource()?)),
            CloudSuspend => (Method::POST, format!("{clusters}/{}/suspend", resource()?)),
            CloudResume => (Method::POST, format!("{clusters}/{}/unsuspend", resource()?)),
            CloudReleases => (Method::GET, format!("/api/cluster/v1/accounts/{account}/releases")),
            CloudEvents => (Method::GET, format!("{}/events", monitoring()?)),
            CloudBackups => (Method::GET, format!("{backup}/backups")),
            CloudCreateBackup => (Method::POST, format!("{backup}/backups")),
            CloudRestoreBackup => (
                Method::POST,
                format!("{backup}/backups/{}/restore", resource()?),
            ),
            CloudDeleteBackup => (Method::DELETE, format!("{backup}/backups/{}", resource()?)),
            CloudRestores => (Method::GET, format!("{backup}/backup_restores")),
            CloudSchedules => (Method::GET, format!("{backup}/backup_schedules")),
            CloudCreateSchedule => (Method::POST, format!("{backup}/backup_schedules")),
            CloudUpdateSchedule => (
                Method::PUT,
                format!("{backup}/backup_schedules/{}", resource()?),
            ),
            CloudDeleteSchedule => (
                Method::DELETE,
                format!("{backup}/backup_schedules/{}", resource()?),
            ),
            CloudMetrics => (Method::GET, format!("{}/summary-metrics", monitoring()?)),
            CloudLogs => (Method::GET, format!("{}/logs", monitoring()?)),
            CloudAlerts => (Method::GET, format!("{}/alerts", monitoring()?)),
            CloudCreateCluster => (Method::POST, clusters),
            CloudUpdateCluster => (Method::PUT, format!("{clusters}/{}", resource()?)),
            CloudDeleteCluster => (Method::DELETE, format!("{clusters}/{}", resource()?)),
            CloudDownscaleRisk => (Method::GET, format!("{clusters}/{}/downscale-risk", resource()?)),
            CloudProviders => (Method::GET, format!("/api/platform/v1/accounts/{account}/cloud-providers")),
            CloudRegions => {
                let provider = self.parameters.get("cloudProviderId").filter(|value| !value.is_empty())
                    .ok_or_else(|| AppError::new(ErrorCode::InvalidInput, "cloudProviderId is required"))?;
                let segment: String = url::form_urlencoded::byte_serialize(provider.as_bytes()).collect();
                (Method::GET, format!("/api/platform/v1/accounts/{account}/cloud-providers/{segment}/regions"))
            },
            CloudPackages => (Method::GET, format!("/api/booking/v1/accounts/{account}/packages")),
            CloudStorageTiers => (Method::GET, format!("/api/booking/v1/accounts/{account}/storage-tiers")),
            CloudQuote => (Method::POST, format!("/api/booking/v1/accounts/{account}/quote")),
            CloudDatabaseKeys => (Method::GET, auth),
            CloudCreateDatabaseKey => (Method::POST, auth),
            CloudDeleteDatabaseKey => {
                let cluster = self.parameters.get("clusterId")
                    .ok_or_else(|| AppError::new(ErrorCode::InvalidInput, "clusterId is required"))?;
                Uuid::parse_str(cluster).map_err(|error| AppError::new(ErrorCode::InvalidInput, error.to_string()))?;
                (Method::DELETE, format!("{auth}/{}", resource()?))
            },
            CloudAccount => (Method::GET, accounts.clone()),
            CloudMembers => (Method::GET, format!("{accounts}/members")),
            CloudDeleteMember => (Method::DELETE, format!("{accounts}/members/{}", resource()?)),
            CloudInvites => (Method::GET, format!("{accounts}/invites")),
            CloudCreateInvite => (Method::POST, format!("{accounts}/invites")),
            CloudDeleteInvite => (Method::DELETE, format!("{accounts}/invites/{}", resource()?)),
            CloudPermissions => (Method::GET, format!("{iam}/permissions")),
            CloudEffectivePermissions => (Method::GET, format!("{iam}/effective-permissions")),
            CloudRoles => (Method::GET, format!("{iam}/roles")),
            CloudCreateRole => (Method::POST, format!("{iam}/roles")),
            CloudUpdateRole => (Method::PUT, format!("{iam}/roles/{}", resource()?)),
            CloudDeleteRole => (Method::DELETE, format!("{iam}/roles/{}", resource()?)),
            CloudUserRoles => (Method::GET, format!("{iam}/users/{}/roles", resource()?)),
            CloudAssignRoles => (Method::POST, format!("{iam}/users/{}/roles", resource()?)),
            CloudManagementKeys => (Method::GET, management.clone()),
            CloudCreateManagementKey => (Method::POST, management.clone()),
            CloudDeleteManagementKey => (Method::DELETE, format!("{management}/{}", resource()?)),
            CloudInvoices => (Method::GET, format!("{billing}/invoices")),
            CloudDiscounts => (Method::GET, format!("{billing}/discounts")),
            CloudCreditContracts => (Method::GET, format!("{billing}/credit-contracts")),
            CloudCommitments => (Method::GET, format!("{billing}/commitments")),
            CloudUsageMetrics => (Method::GET, format!("{}/usage-metrics", monitoring()?)),
        };
        if !self.parameters.is_empty() {
            let mut query = url::form_urlencoded::Serializer::new(String::new());
            for (key, value) in &self.parameters {
                if matches!(self.operation, CloudRegions) && key == "cloudProviderId" { continue; }
                if !key.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
                    return Err(AppError::new(ErrorCode::InvalidInput, "invalid query parameter name"));
                }
                query.append_pair(key, value);
            }
            let query = query.finish();
            if !query.is_empty() { path.push('?'); path.push_str(&query); }
        }
        Ok((method, path))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 路由根据官方公开 proto 构造，账户和资源 ID 不接受任意路径。
    #[test]
    fn extended_routes_keep_account_and_encode_parameters() {
        let account = Uuid::nil();
        let resource = Uuid::from_u128(1);
        let base = |operation| CloudRequest { account, operation, resource: Some(resource), body: None, parameters: BTreeMap::new() };
        for (operation, method, suffix) in [
            (CloudOperation::CloudCreateCluster, Method::POST, "/clusters"),
            (CloudOperation::CloudUpdateCluster, Method::PUT, "/clusters/00000000-0000-0000-0000-000000000001"),
            (CloudOperation::CloudCreateDatabaseKey, Method::POST, "/database-api-keys"),
            (CloudOperation::CloudRoles, Method::GET, "/roles"),
            (CloudOperation::CloudInvoices, Method::GET, "/invoices"),
        ] {
            let (actual, path) = base(operation).route().unwrap();
            assert_eq!(actual, method); assert!(path.ends_with(suffix)); assert!(path.contains(&account.to_string()));
        }
        let mut regions = base(CloudOperation::CloudRegions);
        regions.parameters.insert("cloudProviderId".into(), "aws/../other".into());
        assert!(regions.route().unwrap().1.contains("aws%2F..%2Fother/regions"));
        let mut packages = base(CloudOperation::CloudPackages);
        packages.parameters.insert("cloudProviderRegionId".into(), "a&other=x".into());
        assert!(packages.route().unwrap().1.ends_with("?cloudProviderRegionId=a%26other%3Dx"));
        assert!(base(CloudOperation::CloudDeleteDatabaseKey).route().is_err());
    }
}
