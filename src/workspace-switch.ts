import { createContext, use, useContext, useRef, useState } from "react";
import { databaseError, type DatabaseError } from "./database";

/** 一次资源切换的首屏请求。提交后释放缓存，随后打开的页面照常读取最新数据。 */
export class SwitchReads {
  /** 同一资源切换中，React 重试渲染时复用同一个 Promise。 */
  readonly requests = new Map<string, Promise<ReadResult<unknown>>>();
  /** 新工作区已经可见，后续刷新走组件自己的刷新逻辑。 */
  committed = false;
}

/** 请求失败也是可以提交的新页面状态，错误属于本次选择的目标。 */
interface ReadResult<T> {
  /** 服务端响应，读取失败时为空。 */ data: T | null;
  /** 可呈现的请求错误。 */ error: DatabaseError | null;
}

export const SwitchContext = createContext<SwitchReads | null>(null);

/** 仅在切换中新挂载的面板等待其首屏读取。普通导航和手动刷新仍在原面板中处理。 */
export function useSwitchRead<T>(key: string, read: () => Promise<T>, enabled = true) {
  const scope = useContext(SwitchContext);
  const mountScope = useRef(scope);
  let value: ReadResult<T> | undefined;
  if (enabled && scope && scope === mountScope.current && !scope.committed) {
    let pending = scope.requests.get(key);
    if (!pending) {
      pending = Promise.resolve().then(read).then(
        (data) => ({ data, error: null }),
        (reason) => ({ data: null, error: databaseError(reason) }),
      );
      scope.requests.set(key, pending);
    }
    value = use(pending) as ReadResult<T>;
  }
  const [initial] = useState(value);
  // 组件的首次 effect 使用已完成的结果，避免在提交后重复读取同一资源。
  const skipFirstRead = useRef(!!initial);
  return { initial, skipFirstRead };
}
