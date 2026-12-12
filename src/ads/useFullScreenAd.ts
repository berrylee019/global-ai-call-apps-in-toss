import { useCallback, useEffect, useRef } from 'react';
import { Ads } from '@apps-in-toss/web-framework';
import {
  AD_ERROR_LIMITED_PLACEMENT,
  AD_ERROR_NO_FILL,
  INTERSTITIAL_COOLDOWN_MS,
} from '../config/ads';

interface UseFullScreenAdOptions {
  /** 전면형 광고 그룹 ID */
  adGroupId: string;
  /** 전면 광고 재노출 최소 간격 (기본 3분) */
  cooldownMs?: number;
}

function readErrorCode(error: unknown): number | undefined {
  if (error && typeof error === 'object' && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'number') return code;
  }
  return undefined;
}

/**
 * 전면형 광고를 "보여줄 수 있을 때만, 조용히" 노출하는 훅이에요.
 *
 * - `show()`는 절대 예외를 던지거나 앱의 흐름을 기다리게 하지 않아요. (fire-and-forget)
 * - 지원하지 않는 환경(일반 브라우저, 낮은 토스 앱 버전)에서는 아무 일도 하지 않아요.
 * - `1005`(광고가 제한된 지면)를 받으면 그 세션에서는 더 이상 시도하지 않아요.
 * - `1003`(재고 부족)·네트워크 오류·`failedToShow`는 짧은 간격으로 반복 요청하지 않도록
 *   쿨다운을 그대로 적용해요.
 * - 언마운트 시 등록한 리스너를 모두 해제해요.
 */
export function useFullScreenAd({ adGroupId, cooldownMs = INTERSTITIAL_COOLDOWN_MS }: UseFullScreenAdOptions) {
  const lastAttemptAtRef = useRef(0);
  const inFlightRef = useRef(false);
  const blockedRef = useRef(false);
  const cleanupsRef = useRef<Array<() => void>>([]);

  const releaseAll = useCallback(() => {
    const pending = cleanupsRef.current;
    cleanupsRef.current = [];
    pending.forEach((cleanup) => {
      try {
        cleanup();
      } catch {
        // 해제 중 오류는 무시
      }
    });
  }, []);

  useEffect(() => releaseAll, [releaseAll]);

  const show = useCallback(() => {
    if (blockedRef.current || inFlightRef.current) return;

    const now = Date.now();
    if (now - lastAttemptAtRef.current < cooldownMs) return;

    let supported = false;
    try {
      supported = Ads.loadFullScreenAd.isSupported() && Ads.showFullScreenAd.isSupported();
    } catch {
      supported = false;
    }
    if (!supported) {
      // 이 환경에서는 전면 광고를 쓸 수 없어요. 다음에도 바로 건너뛰도록 표시해 둬요.
      blockedRef.current = true;
      return;
    }

    lastAttemptAtRef.current = now;
    inFlightRef.current = true;
    releaseAll();

    let settled = false;
    let showing = false;

    const finish = () => {
      if (settled) return;
      settled = true;
      inFlightRef.current = false;
      releaseAll();
    };

    const handleError = (error: unknown) => {
      const code = readErrorCode(error);
      if (code === AD_ERROR_LIMITED_PLACEMENT) {
        // 광고 운영 정책상 송출이 제한된 지면: 이 세션에서는 다시 요청하지 않아요.
        blockedRef.current = true;
      } else if (code === AD_ERROR_NO_FILL) {
        // 일시적인 재고 부족: 쿨다운이 지난 뒤에만 다시 시도해요.
      }
      console.warn('[ads] 전면 광고를 노출하지 못했어요. 앱 기능은 그대로 동작해요.', code ?? error);
      finish();
    };

    const showLoadedAd = () => {
      if (settled || showing) return;
      showing = true;
      try {
        const unsubscribeShow = Ads.showFullScreenAd({
          options: { adGroupId },
          onEvent: (event) => {
            if (event.type === 'failedToShow') {
              finish();
              return;
            }
            if (event.type === 'dismissed' || event.type === 'clicked') {
              finish();
            }
          },
          onError: handleError,
        });
        cleanupsRef.current.push(unsubscribeShow);
      } catch (error) {
        handleError(error);
      }
    };

    try {
      const unsubscribeLoad = Ads.loadFullScreenAd({
        options: { adGroupId },
        onEvent: (event) => {
          if (settled) return;
          if (event.type === 'loaded') showLoadedAd();
        },
        onError: handleError,
      });
      cleanupsRef.current.push(unsubscribeLoad);
    } catch (error) {
      handleError(error);
    }

    // 광고가 뜬 채로 화면이 오래 유지되는 등 이벤트가 끝내 오지 않아도
    // 다음 노출이 영구히 막히지 않도록 안전장치를 둬요.
    if (!settled) {
      const safetyTimer = window.setTimeout(finish, 90 * 1000);
      cleanupsRef.current.push(() => window.clearTimeout(safetyTimer));
    }
  }, [adGroupId, cooldownMs, releaseAll]);

  return { show };
}
