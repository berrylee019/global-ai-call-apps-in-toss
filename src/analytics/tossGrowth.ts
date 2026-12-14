import { Analytics, Review } from '@apps-in-toss/web-framework';

/**
 * 앱인토스 성장 도구 공통 래퍼 — 핵심 지표(Analytics.log)와 리뷰 요청(Review.request)
 *
 * 원칙
 * - 토스 앱 밖(일반 브라우저·개발 서버)이거나, SDK·토스 앱 버전이 지원하지 않거나,
 *   호출이 실패해도 **절대 예외를 던지지 않아요.** 지표·리뷰 요청이 앱의 본래 기능을 막으면 안 돼요.
 * - 리뷰 요청은 **한 세션에 한 번만** 해요. sessionStorage 키로 기억하고, 저장소를 쓸 수 없는
 *   환경에서는 메모리 플래그로 대신해요.
 * - 개인정보·민감정보는 절대 넣지 않아요. params 에는 화면에서 쓰는 구분자·개수·구간(bucket) 같은
 *   값만 넣어요. (이름·전화번호·금액 원본·메모 본문 등은 금지)
 */

/** 지표 종류 (앱인토스 log_type 중 이 앱들에서 쓰는 값) */
export type TrackLogType = 'event' | 'click' | 'screen' | 'impression';

/** params 에 넣을 수 있는 값 (그 밖의 값은 무시해요) */
export type TrackParamValue = string | number | boolean;

export type TrackParams = Record<string, TrackParamValue>;

/** 리뷰 요청을 이미 했는지 기억하는 sessionStorage 키 (세션 단위 1회) */
export const REVIEW_SESSION_KEY = 'ait_review_requested_v1';

/** 리뷰 요청을 부르기 전 잠깐 기다리는 기본 시간 — 전면 광고·화면 전환과 겹치지 않게 해요. */
export const REVIEW_DELAY_MS = 1200;

interface AnalyticsLike {
  log?: (params: { log_name: string; log_type: TrackLogType; params: TrackParams }) => unknown;
}

interface ReviewRequestLike {
  (): Promise<void>;
  isSupported?: () => boolean;
}

interface ReviewLike {
  request?: ReviewRequestLike;
}

interface StorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

export interface GrowthDeps {
  analytics?: AnalyticsLike | null;
  review?: ReviewLike | null;
  /** 테스트용 저장소 주입. 생략하면 sessionStorage 를 찾아서 써요. */
  storage?: StorageLike | null;
}

/** sessionStorage 를 안전하게 찾아요. 없는 환경(서버 렌더·일부 웹뷰)에서는 null. */
function readSessionStorage(): StorageLike | null {
  try {
    const candidate = (globalThis as { sessionStorage?: StorageLike }).sessionStorage;
    if (!candidate) return null;
    // 접근이 막힌 브라우저(사생활 보호 모드 등)에서는 setItem 에서 예외가 나요.
    const probeKey = '__ait_growth_probe__';
    candidate.setItem(probeKey, '1');
    return candidate;
  } catch {
    return null;
  }
}

/** params 에서 string·number·boolean 만 남겨요. (undefined·null·객체·함수는 버려요) */
export function sanitizeParams(params: TrackParams | undefined): TrackParams {
  const clean: TrackParams = {};
  if (!params || typeof params !== 'object') return clean;
  for (const [key, value] of Object.entries(params)) {
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      clean[key] = value;
    }
  }
  return clean;
}

export interface TossGrowth {
  /** 핵심 지표 한 건을 남겨요. 실패해도 조용히 넘어가요. */
  trackEvent: (logName: string, params?: TrackParams, logType?: TrackLogType) => void;
  /** 세션에 한 번만 리뷰를 요청해요. 요청했으면 true, 건너뛰었으면 false. */
  triggerReviewOnce: (source: string) => Promise<boolean>;
  /** 이 세션에서 이미 리뷰를 요청했는지 */
  hasRequestedReview: () => boolean;
  /**
   * 화면 전환·광고와 겹치지 않도록 잠깐 뒤에 리뷰를 요청해요. (fire-and-forget)
   * 타이머를 쓸 수 없는 환경에서는 즉시 시도해요.
   */
  scheduleReviewOnce: (source: string, delayMs?: number) => void;
}

/**
 * 래퍼를 만들어요. 기본 인스턴스(tossGrowth)는 실제 SDK를 쓰고,
 * 테스트에서는 가짜 analytics·review·storage 를 넣어 동작만 확인해요.
 */
export function createTossGrowth(deps: GrowthDeps = {}): TossGrowth {
  const analytics = deps.analytics ?? null;
  const review = deps.review ?? null;

  let cachedStorage: StorageLike | null | undefined;
  let requestedInMemory = false;

  const getStorage = (): StorageLike | null => {
    if (deps.storage !== undefined) return deps.storage;
    if (cachedStorage === undefined) cachedStorage = readSessionStorage();
    return cachedStorage;
  };

  const trackEvent = (logName: string, params?: TrackParams, logType: TrackLogType = 'event'): void => {
    try {
      if (!logName) return;
      const log = analytics?.log;
      if (typeof log !== 'function') return;
      const result = log({ log_name: logName, log_type: logType, params: sanitizeParams(params) });
      // Promise 를 돌려주는 구현에서 거부(reject)가 나도 화면에 unhandled rejection 이 남지 않게 해요.
      if (result && typeof (result as Promise<unknown>).catch === 'function') {
        (result as Promise<unknown>).catch(() => {});
      }
    } catch {
      // 토스 앱 밖·미지원 버전·브리지 오류: 지표는 포기하고 앱은 그대로 진행해요.
    }
  };

  const hasRequestedReview = (): boolean => {
    if (requestedInMemory) return true;
    try {
      return getStorage()?.getItem(REVIEW_SESSION_KEY) != null;
    } catch {
      return false;
    }
  };

  const markReviewRequested = (source: string): void => {
    requestedInMemory = true;
    try {
      getStorage()?.setItem(REVIEW_SESSION_KEY, source || '1');
    } catch {
      // 저장 실패는 무시해요. 메모리 플래그로 이번 실행에서는 한 번만 부르게 돼요.
    }
  };

  const triggerReviewOnce = async (source: string): Promise<boolean> => {
    try {
      if (hasRequestedReview()) return false;

      const request = review?.request;
      if (typeof request !== 'function') return false;

      let supported = false;
      try {
        supported = typeof request.isSupported === 'function' ? request.isSupported() === true : false;
      } catch {
        supported = false;
      }
      if (!supported) return false;

      // 부르기 전에 표시해요. (광고·화면 전환과 겹쳐 두 번 불리는 일을 막아요)
      markReviewRequested(source);

      try {
        await request();
        return true;
      } catch {
        // 사용자가 닫았거나 브리지 오류: 앱 흐름은 그대로예요.
        return false;
      }
    } catch {
      return false;
    }
  };

  const scheduleReviewOnce = (source: string, delayMs: number = REVIEW_DELAY_MS): void => {
    try {
      if (hasRequestedReview()) return;
      if (typeof globalThis.setTimeout !== 'function') {
        void triggerReviewOnce(source);
        return;
      }
      globalThis.setTimeout(() => {
        void triggerReviewOnce(source);
      }, Math.max(0, delayMs));
    } catch {
      // 타이머를 못 쓰는 환경에서도 앱은 그대로 진행해요.
    }
  };

  return { trackEvent, triggerReviewOnce, hasRequestedReview, scheduleReviewOnce };
}

/** 이 앱들이 함께 쓰는 기본 인스턴스 (실제 앱인토스 SDK) */
export const tossGrowth = createTossGrowth({ analytics: Analytics, review: Review });

export const trackEvent = tossGrowth.trackEvent;
export const triggerReviewOnce = tossGrowth.triggerReviewOnce;
export const hasRequestedReview = tossGrowth.hasRequestedReview;
export const scheduleReviewOnce = tossGrowth.scheduleReviewOnce;
