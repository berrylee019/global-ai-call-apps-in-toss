import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  REVIEW_SESSION_KEY,
  createTossGrowth,
  sanitizeParams,
  type TrackLogType,
  type TrackParams,
} from '../src/analytics/tossGrowth';

/**
 * 성장 도구 래퍼 점검
 *
 * - 토스 앱 밖·미지원 환경·SDK 오류에서도 예외가 새어 나오지 않는지
 * - 리뷰 요청이 한 세션에 한 번만 나가는지
 * 를 가짜 SDK로 확인해요.
 */

interface LogCall {
  log_name: string;
  log_type: TrackLogType;
  params: TrackParams;
}

function fakeStorage(seed: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(seed));
  return {
    map,
    getItem: (key: string) => (map.has(key) ? (map.get(key) as string) : null),
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

function fakeAnalytics() {
  const calls: LogCall[] = [];
  return {
    calls,
    log: (params: LogCall) => {
      calls.push(params);
      return Promise.resolve();
    },
  };
}

function fakeReview(options: { supported?: boolean | (() => boolean); fail?: boolean } = {}) {
  const calls: number[] = [];
  const supported = options.supported ?? true;
  const request = Object.assign(
    async () => {
      calls.push(Date.now());
      if (options.fail) throw new Error('review bridge failed');
    },
    {
      isSupported: () => {
        if (typeof supported === 'function') return supported();
        return supported;
      },
    },
  );
  return { calls, request };
}

beforeEach(() => {
  vi.useRealTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('trackEvent', () => {
  it('log_name·log_type·params 를 앱인토스 계약대로 넘겨요', () => {
    const analytics = fakeAnalytics();
    const growth = createTossGrowth({ analytics, review: null, storage: fakeStorage() });

    growth.trackEvent('calc_completed', { calc_type: 'severance' });

    expect(analytics.calls).toEqual([
      { log_name: 'calc_completed', log_type: 'event', params: { calc_type: 'severance' } },
    ]);
  });

  it('log_type 을 지정할 수 있고, params 가 없으면 빈 객체를 넘겨요', () => {
    const analytics = fakeAnalytics();
    const growth = createTossGrowth({ analytics, review: null, storage: fakeStorage() });

    growth.trackEvent('tab_open', undefined, 'screen');

    expect(analytics.calls[0]).toEqual({ log_name: 'tab_open', log_type: 'screen', params: {} });
  });

  it('string·number·boolean 이 아닌 값은 params 에서 걸러요', () => {
    expect(
      sanitizeParams({
        ok: 'value',
        count: 3,
        flag: true,
        // 아래 값들은 지표에 남기지 않아요.
        ...({ none: null, missing: undefined, nested: { a: 1 }, list: [1, 2] } as unknown as TrackParams),
      }),
    ).toEqual({ ok: 'value', count: 3, flag: true });
  });

  it('SDK 가 없는 환경(모듈 모킹·구버전)에서는 아무 일도 없이 넘어가요', () => {
    const growth = createTossGrowth({ analytics: null, review: null, storage: fakeStorage() });
    expect(() => growth.trackEvent('anything', { a: 1 })).not.toThrow();
    // log 속성이 undefined 인 경우도 같아요.
    const partial = createTossGrowth({ analytics: {} as never, review: null, storage: fakeStorage() });
    expect(() => partial.trackEvent('anything')).not.toThrow();
  });

  it('SDK 가 예외를 던져도 앱 흐름을 막지 않아요', () => {
    const growth = createTossGrowth({
      analytics: {
        log: () => {
          throw new Error('bridge not ready');
        },
      },
      review: null,
      storage: fakeStorage(),
    });

    expect(() => growth.trackEvent('calc_completed', { calc_type: 'severance' })).not.toThrow();
  });

  it('SDK 가 거부된 Promise 를 돌려줘도 unhandled rejection 이 남지 않아요', async () => {
    const growth = createTossGrowth({
      analytics: { log: () => Promise.reject(new Error('network')) },
      review: null,
      storage: fakeStorage(),
    });

    growth.trackEvent('calc_completed');
    // 거부가 잡히지 않았다면 이 대기 뒤에 프로세스 경고/ 실패가 남아요.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(true).toBe(true);
  });

  it('log_name 이 비어 있으면 SDK 를 부르지 않아요', () => {
    const analytics = fakeAnalytics();
    const growth = createTossGrowth({ analytics, review: null, storage: fakeStorage() });

    growth.trackEvent('');
    expect(analytics.calls).toHaveLength(0);
  });
});

describe('triggerReviewOnce', () => {
  it('지원되는 토스 앱에서는 리뷰를 한 번 요청해요', async () => {
    const review = fakeReview({ supported: true });
    const storage = fakeStorage();
    const growth = createTossGrowth({ analytics: null, review, storage });

    await expect(growth.triggerReviewOnce('calc_completed')).resolves.toBe(true);
    expect(review.calls).toHaveLength(1);
    expect(storage.map.get(REVIEW_SESSION_KEY)).toBe('calc_completed');
  });

  it('같은 세션에서 다시 불러도 두 번 요청하지 않아요', async () => {
    const review = fakeReview({ supported: true });
    const growth = createTossGrowth({ analytics: null, review, storage: fakeStorage() });

    await growth.triggerReviewOnce('calc_completed');
    await growth.triggerReviewOnce('calc_completed');
    await growth.triggerReviewOnce('tab_open');

    expect(review.calls).toHaveLength(1);
    expect(growth.hasRequestedReview()).toBe(true);
  });

  it('화면을 다시 열어(새 인스턴스)도 같은 세션이면 요청하지 않아요', async () => {
    const review = fakeReview({ supported: true });
    const storage = fakeStorage();

    const first = createTossGrowth({ analytics: null, review, storage });
    await first.triggerReviewOnce('calc_completed');

    const second = createTossGrowth({ analytics: null, review, storage });
    await expect(second.triggerReviewOnce('calc_completed')).resolves.toBe(false);
    expect(review.calls).toHaveLength(1);
  });

  it('저장소를 쓸 수 없어도 한 인스턴스에서는 한 번만 요청해요', async () => {
    const review = fakeReview({ supported: true });
    const growth = createTossGrowth({ analytics: null, review, storage: null });

    await growth.triggerReviewOnce('saving_recorded');
    await growth.triggerReviewOnce('saving_recorded');

    expect(review.calls).toHaveLength(1);
  });

  it('미지원 환경(isSupported=false)에서는 요청하지 않아요', async () => {
    const review = fakeReview({ supported: false });
    const storage = fakeStorage();
    const growth = createTossGrowth({ analytics: null, review, storage });

    await expect(growth.triggerReviewOnce('calc_completed')).resolves.toBe(false);
    expect(review.calls).toHaveLength(0);
    // 시도하지 않았으니 세션 표시도 남기지 않아요. (나중에 지원되는 화면에서 다시 시도 가능)
    expect(storage.map.has(REVIEW_SESSION_KEY)).toBe(false);
  });

  it('isSupported 가 예외를 던져도 요청하지 않고 조용히 넘어가요', async () => {
    const review = fakeReview({
      supported: () => {
        throw new Error('window is not defined');
      },
    });
    const growth = createTossGrowth({ analytics: null, review, storage: fakeStorage() });

    await expect(growth.triggerReviewOnce('calc_completed')).resolves.toBe(false);
    expect(review.calls).toHaveLength(0);
  });

  it('Review.request 가 실패해도 예외를 밖으로 던지지 않아요', async () => {
    const review = fakeReview({ supported: true, fail: true });
    const growth = createTossGrowth({ analytics: null, review, storage: fakeStorage() });

    await expect(growth.triggerReviewOnce('calc_completed')).resolves.toBe(false);
    expect(review.calls).toHaveLength(1);
  });

  it('Review 자체가 없는 환경에서는 요청하지 않아요', async () => {
    const growth = createTossGrowth({ analytics: null, review: null, storage: fakeStorage() });
    await expect(growth.triggerReviewOnce('calc_completed')).resolves.toBe(false);
  });
});

describe('scheduleReviewOnce', () => {
  it('잠깐 뒤에 한 번만 요청해요 (광고·화면 전환과 겹치지 않게)', async () => {
    vi.useFakeTimers();
    const review = fakeReview({ supported: true });
    const growth = createTossGrowth({ analytics: null, review, storage: fakeStorage() });

    growth.scheduleReviewOnce('ladder_result_revealed', 1200);
    growth.scheduleReviewOnce('ladder_result_revealed', 1200);

    expect(review.calls).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1200);
    expect(review.calls).toHaveLength(1);
  });
});
