/** 已接入的列表接口中，少数使用语义字段而不是 items。 */
const collectionFields: Record<string, string> = { cloudPermissions: "permissions", cloudEffectivePermissions: "permissions", cloudUserRoles: "roles" };

/** 按官方 proto 的响应字段取列表，不把结构错误悄悄解释为空结果。 */
export function cloudItems<T>(operation: string, value: unknown): T[] {
  const field = collectionFields[operation] ?? "items";
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new SyntaxError("Expected a Cloud response object");
  const items = (value as Record<string, unknown>)[field];
  // protobuf JSON 允许省略空 repeated 字段。
  if (items === undefined) return [];
  if (!Array.isArray(items)) throw new SyntaxError(`Expected Cloud response array: ${field}`);
  return items as T[];
}
