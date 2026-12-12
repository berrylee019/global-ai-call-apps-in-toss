/**
 * 앱인토스 인앱 광고 설정 (광고 그룹 ID를 관리하는 단일 지점)
 *
 * - 콘솔에서 실제 광고 그룹 ID를 발급받기 전까지는 앱인토스 공식 테스트 ID를 기본값으로 써요.
 *   배너(리스트형): ait-ad-test-banner-id
 *   전면형: ait-ad-test-interstitial-id
 * - 실제 ID를 발급받으면 아래 두 방법 중 하나만 하면 돼요.
 *   1) Vite 환경변수: .env.local 같은 파일에 VITE_TOSS_BANNER_AD_GROUP_ID / VITE_TOSS_INTERSTITIAL_AD_GROUP_ID를 넣고 다시 빌드
 *   2) 이 파일의 기본값 문자열을 실제 ID로 교체
 * - 테스트 ID가 아닌 실제 ID로는 테스트하지 마세요. (광고 운영 정책 위반으로 제재될 수 있어요)
 */

function readEnv(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

export const AD_GROUP_IDS = {
  /** 리스트형 배너 광고 그룹 ID */
  banner: readEnv(import.meta.env.VITE_TOSS_BANNER_AD_GROUP_ID) ?? 'ait-ad-test-banner-id',
  /** 전면형 광고 그룹 ID */
  interstitial: readEnv(import.meta.env.VITE_TOSS_INTERSTITIAL_AD_GROUP_ID) ?? 'ait-ad-test-interstitial-id',
} as const;

/** 전면 광고를 다시 노출하기까지의 최소 간격 (같은 사용자에게 너무 자주 노출하지 않도록) */
export const INTERSTITIAL_COOLDOWN_MS = 3 * 60 * 1000;

/** 배너를 붙인 뒤 이 시간 동안 아무 이벤트도 오지 않으면 빈 영역을 숨겨요. */
export const BANNER_RENDER_TIMEOUT_MS = 10 * 1000;

/** 앱인토스 광고 에러 코드: 광고 재고 부족 (일시적) */
export const AD_ERROR_NO_FILL = 1003;

/** 앱인토스 광고 에러 코드: 광고가 제한된 지면 (운영 정책상 송출 불가 → 광고 영역을 숨기고 재시도하지 않음) */
export const AD_ERROR_LIMITED_PLACEMENT = 1005;

/** 배너 컨테이너 표준 높이 (앱인토스 가이드: 고정형 102px) */
export const BANNER_SLOT_HEIGHT = 102;
