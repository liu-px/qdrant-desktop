/** Cloud 集群返回的数据库访问端点，URL 与协议端口分别提供。 */
export interface CloudEndpoint {
  /** 不包含凭据的 HTTPS 基础地址。 */ url?: string;
  /** REST 服务端口，缺省时沿用 URL 端口或 6333。 */ restPort?: number;
  /** gRPC 服务端口，缺省使用 6334。 */ grpcPort?: number;
}

/** 尊重 Cloud 元数据中的协议端口，避免把 REST 请求误发到默认的 443。 */
export function cloudEndpointUrls(endpoint?: CloudEndpoint): { restUrl: string; grpcUrl: string } {
  const rest = new URL(endpoint?.url ?? "");
  if (rest.protocol !== "https:" || rest.username || rest.password || rest.search || rest.hash) throw new SyntaxError("Invalid Cloud HTTPS endpoint");
  const port = (value: unknown) => {
    const number = Number(value);
    if (!Number.isSafeInteger(number) || number < 1 || number > 65535) throw new SyntaxError("Invalid Cloud endpoint port");
    return String(number);
  };
  const grpc = new URL(rest);
  rest.port = port(endpoint?.restPort ?? (rest.port || 6333));
  grpc.port = port(endpoint?.grpcPort ?? 6334);
  return { restUrl: rest.href.replace(/\/$/, ""), grpcUrl: grpc.href.replace(/\/$/, "") };
}
