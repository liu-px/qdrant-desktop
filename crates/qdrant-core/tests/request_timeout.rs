//! 通过本地延迟 HTTP 服务验证长分析请求的时限，不访问外部数据库。

use qdrant_core::{ErrorCode, Profile, Request, Session};
use tokio::{io::{AsyncReadExt, AsyncWriteExt}, net::TcpListener};

/// 默认超时仍生效，显式时限只对单次请求生效，权限检查不会被绕过。
#[tokio::test]
async fn per_request_timeout_preserves_session_defaults_and_permissions() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        loop {
            let (mut stream, _) = listener.accept().await.unwrap();
            tokio::spawn(async move {
                let mut input = [0; 4096];
                let _ = stream.read(&mut input).await;
                tokio::time::sleep(std::time::Duration::from_millis(600)).await;
                let body = r#"{"result":true,"status":"ok"}"#;
                let response = format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
                let _ = stream.write_all(response.as_bytes()).await;
            });
        }
    });
    let profile = Profile { id: String::new(), name: "timeout-test".into(), icon: None,
        rest_url: format!("http://{address}"), grpc_url: String::new(), timeout_ms: 100, ca_pem: String::new(), read_only: true };
    let session = Session::new(&profile, "").unwrap();
    let read = || Request { method: "GET".into(), path: "/healthz".into(), body: None };
    assert_eq!(session.execute(read()).await.unwrap_err().code, ErrorCode::Timeout);
    let response = session.execute_with_timeout(read(), Some(2000)).await.unwrap();
    assert_eq!(response.status, 200);
    assert!(response.elapsed_ms >= 500);
    assert_eq!(session.execute(read()).await.unwrap_err().code, ErrorCode::Timeout);
    assert_eq!(session.execute_with_timeout(read(), Some(300001)).await.unwrap_err().code, ErrorCode::InvalidInput);
    let write = Request { method: "DELETE".into(), path: "/collections/example".into(), body: None };
    assert_eq!(session.execute_with_timeout(write, Some(2000)).await.unwrap_err().code, ErrorCode::Unauthorized);
    server.abort();
}

/// 真实大图只读验收，集合由单独脚本准备；与桌面调用同一 Rust 请求方法。
#[tokio::test]
#[ignore = "requires the generated disposable 100000-point collection"]
async fn large_matrix_uses_extended_budget_and_retains_uint64_ids() {
    let profile = Profile { id: String::new(), name: "large-map-test".into(), icon: None,
        rest_url: std::env::var("QDRANT_TEST_REST").unwrap(), grpc_url: String::new(), timeout_ms: 100,
        ca_pem: String::new(), read_only: true };
    let collection = std::env::var("QDRANT_TEST_COLLECTION").unwrap();
    let session = Session::new(&profile, "").unwrap();
    let response = session.execute_with_timeout(Request { method: "POST".into(),
        path: format!("/collections/{collection}/points/search/matrix/offsets"),
        body: Some(r#"{"sample":100000,"limit":15}"#.into()) }, Some(180000)).await.unwrap();
    let body: serde_json::Value = serde_json::from_str(&response.body).unwrap();
    let graph = &body["result"];
    assert_eq!(graph["ids"].as_array().unwrap().len(), 100000);
    assert_eq!(graph["scores"].as_array().unwrap().len(), 1500000);
    let ids = graph["ids"].as_array().unwrap();
    for value in (u64::MAX - 7)..=u64::MAX { assert!(ids.iter().any(|id| id.as_u64() == Some(value))); }
    println!("Rust large matrix: {} bytes, {} ms, 100000 points and 1500000 edges", response.body.len(), response.elapsed_ms);
}
