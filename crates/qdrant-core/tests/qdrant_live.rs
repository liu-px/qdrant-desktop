//! 在专用 Qdrant 容器里验证真实的协议、64 位 ID 和文件往返。

use std::sync::atomic::AtomicBool;

use qdrant_core::{
    ErrorCode, Profile, Request, Response, Session,
    formats::{self, FieldMapping, Format},
    snapshots,
    transfer::{copy_points, create_copy_target, export_jsonl, import_jsonl},
};
use serde_json::Value;

/// 向测试实例发出请求，断言该请求成功。
async fn send(session: &Session, method: &str, path: &str, body: Option<&str>) -> Response {
    session
        .execute(Request {
            method: method.into(),
            path: path.into(),
            body: body.map(str::to_owned),
        })
        .await
        .unwrap()
}

/// 该测试写入集合和快照，只能对一次性测试实例运行。
#[tokio::test]
#[ignore = "requires a disposable Qdrant instance"]
async fn query_and_transfer_round_trip() {
    let profile = Profile {
        id: String::new(),
        name: "integration".into(),
        icon: None,
        rest_url: std::env::var("QDRANT_TEST_REST").unwrap(),
        grpc_url: std::env::var("QDRANT_TEST_GRPC").unwrap(),
        timeout_ms: 10000,
        ca_pem: String::new(),
        read_only: false,
    };
    let session = Session::new(&profile, "").unwrap();
    let info = session.health().await.unwrap();
    assert_eq!(info["grpc"], true, "gRPC health must actually succeed");
    assert_eq!(info["version"], "1.20.2");

    let name_suffix = std::process::id();
    let source = format!("source_{name_suffix}");
    let target = format!("target_{name_suffix}");
    let clone = format!("clone_{name_suffix}");
    for name in [&source, &target] {
        send(
            &session,
            "PUT",
            &format!("/collections/{name}"),
            Some(r#"{"vectors":{"size":3,"distance":"Cosine"}}"#),
        )
        .await;
    }
    assert!(session.collections().await.unwrap().contains(&source));

    let directory = tempfile::tempdir().unwrap();
    let input = directory.path().join("input.jsonl");
    let exported = directory.path().join("exported.jsonl");
    std::fs::write(
        &input,
        concat!(
            "{\"id\":18446744073709551615,\"vector\":[0,1,0],\"payload\":{\"title\":\"中文\"}}\n",
            "{\"id\":1,\"vector\":[1,0,0]}\n",
            "invalid-json\n",
        ),
    )
    .unwrap();
    let cancel = AtomicBool::new(false);
    let loaded = import_jsonl(&session, &source, &input, &cancel, |_| {})
        .await
        .unwrap();
    assert_eq!(
        (loaded.read, loaded.written, loaded.failed, loaded.uncertain),
        (3, 2, 1, 0)
    );
    assert_eq!(loaded.issues[0].first, 3);

    let scroll = format!("/collections/{source}/points/scroll");
    let page = send(
        &session,
        "POST",
        &scroll,
        Some(r#"{"limit":1,"with_payload":true}"#),
    )
    .await;
    let parsed: Value = serde_json::from_str(&page.body).unwrap();
    assert_eq!(
        parsed["result"]["next_page_offset"].as_u64(),
        Some(u64::MAX)
    );
    let next = send(
        &session,
        "POST",
        &scroll,
        Some(r#"{"offset":18446744073709551615,"limit":1}"#),
    )
    .await;
    assert!(next.body.contains("18446744073709551615"));
    let grpc_page = session
        .interactive_read(
            &source,
            "scroll",
            r#"{"offset":18446744073709551615,"limit":1,"with_payload":true,"with_vector":false}"#
                .into(),
        )
        .await
        .unwrap();
    let grpc_body: Value = serde_json::from_str(&grpc_page.body).unwrap();
    assert_eq!(
        grpc_body["result"]["points"][0]["id"].as_u64(),
        Some(u64::MAX)
    );
    assert!(
        grpc_body.get("usage").is_none(),
        "expected a gRPC-normalized result"
    );

    let query = send(
        &session,
        "POST",
        &format!("/collections/{source}/points/query"),
        Some(r#"{"query":[0,1,0],"limit":1,"with_payload":true}"#),
    )
    .await;
    assert!(query.body.contains("18446744073709551615"));
    assert!(query.body.contains("中文"));
    let grpc_query = session
        .interactive_read(
            &source,
            "query",
            r#"{"query":[0,1,0],"limit":1,"with_payload":true,"with_vector":false}"#.into(),
        )
        .await
        .unwrap();
    let grpc_result: Value = serde_json::from_str(&grpc_query.body).unwrap();
    assert_eq!(
        grpc_result["result"]["points"][0]["id"].as_u64(),
        Some(u64::MAX)
    );
    assert_eq!(
        grpc_result["result"]["points"][0]["payload"]["title"],
        "中文"
    );
    assert!(
        grpc_result.get("usage").is_none(),
        "expected a gRPC-normalized result"
    );
    let group = send(
        &session,
        "POST",
        &format!("/collections/{source}/points/query/batch"),
        Some(r#"{"searches":[{"query":[0,1,0],"limit":1}]}"#),
    )
    .await;
    assert!(group.body.contains("18446744073709551615"));

    let written = export_jsonl(&session, &source, &exported, None, &cancel, |_| {})
        .await
        .unwrap();
    assert_eq!(written.written, 2);
    assert!(
        std::fs::read_to_string(&exported)
            .unwrap()
            .contains("18446744073709551615")
    );
    let reimport = import_jsonl(&session, &target, &exported, &cancel, |_| {})
        .await
        .unwrap();
    assert_eq!(
        (reimport.read, reimport.written, reimport.failed),
        (2, 2, 0)
    );
    for (format, extension) in [(Format::Csv, "csv"), (Format::Parquet, "parquet")] {
        let output = directory.path().join(format!("export.{extension}"));
        formats::encode(format, std::fs::File::open(&exported).unwrap(), &output, &cancel).unwrap();
        let preview = formats::preview(format, &output, &FieldMapping::default()).unwrap();
        assert!(preview.iter().any(|row| row["id"].as_u64() == Some(u64::MAX) && row["payload"]["title"] == "中文"));
        let staged = tempfile::NamedTempFile::new().unwrap();
        formats::normalize(format, &output, &FieldMapping::default(), staged.reopen().unwrap(), &cancel).unwrap();
        let written = import_jsonl(&session, &target, staged.path(), &cancel, |_| {}).await.unwrap();
        assert_eq!((written.written, written.failed, written.uncertain), (2, 0, 0));
    }
    send(&session, "PUT", &format!("/collections/{source}/index?wait=true"),
        Some(r#"{"field_name":"title","field_schema":{"type":"text","scoring":{"type":"bm25"}}}"#)).await;
    let bm25 = send(&session, "POST", &format!("/collections/{source}/points/query"),
        Some(r#"{"query":{"text":"中文"},"using":"title","limit":1,"with_payload":true}"#)).await;
    assert!(bm25.body.contains("18446744073709551615"));
    create_copy_target(&session, &source, &session, &clone).await.unwrap();
    let copied = copy_points(&session, &source, &session, &clone, None, &cancel, |_| {})
        .await
        .unwrap();
    assert_eq!((copied.read, copied.written, copied.failed), (2, 2, 0));

    let read_only = Session::new(
        &Profile {
            read_only: true,
            ..profile
        },
        "",
    )
    .unwrap();
    let blocked = read_only
        .execute(Request {
            method: "POST".into(),
            path: format!("/collections/{source}/points/delete"),
            body: Some(r#"{"points":[1]}"#.into()),
        })
        .await
        .unwrap_err();
    assert_eq!(blocked.code, ErrorCode::Unauthorized);
    assert!(!blocked.outcome_unknown);
    drop(send(&read_only, "POST", &scroll, Some(r#"{"limit":1}"#)).await);

    let snapshot = send(
        &session,
        "POST",
        &format!("/collections/{source}/snapshots?wait=true"),
        None,
    )
    .await;
    let metadata: Value = serde_json::from_str(&snapshot.body).unwrap();
    let snapshot_name = metadata["result"]["name"].as_str().unwrap();
    let checksum = metadata["result"]["checksum"].as_str();
    let local = directory.path().join("local.snapshot");
    let result = snapshots::download(&session, &source, snapshot_name, &local)
        .await
        .unwrap();
    assert!(result.bytes > 0);
    let restored = format!("restored_{name_suffix}");
    let uploaded = snapshots::upload(&session, &restored, &local, "snapshot", checksum)
        .await
        .unwrap();
    assert_eq!(result.bytes, uploaded.bytes);
    let read_back = send(
        &session,
        "POST",
        &format!("/collections/{restored}/points/count"),
        Some(r#"{"exact":true}"#),
    )
    .await;
    assert_eq!(
        serde_json::from_str::<Value>(&read_back.body).unwrap()["result"]["count"],
        2
    );
}
