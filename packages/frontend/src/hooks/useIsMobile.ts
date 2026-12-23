import { useMediaQuery } from './useMediaQuery';

const MOBILE_QUERY = '(max-width: 768px)';

/**
 * viewport幅が768px以下かどうかをリアクティブに判定する。
 * XTermView.tsx のmatchMedia + changeリスナーパターンを共通化したもの。
 */
export function useIsMobile(): boolean {
  return useMediaQuery(MOBILE_QUERY);
}
