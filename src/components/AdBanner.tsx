import { useEffect, useRef, useState } from 'react';
import { Ads } from '@apps-in-toss/web-framework';
import { AD_GROUP_IDS, BANNER_RENDER_TIMEOUT_MS, BANNER_SLOT_HEIGHT } from '../config/ads';
import { ensureBannerInitialized, isBannerSupported } from '../ads/bannerSdk';

type SlotState = 'loading' | 'visible' | 'hidden';

interface AdBannerProps {
  adGroupId?: string;
}

/**
 * 앱인토스 배너 광고(리스트형) 슬롯이에요.
 *
 * 지켜야 하는 규칙 (앱인토스 가이드)
 * - 컨테이너 폭은 화면 폭과 같아야 하고(100%), 안쪽은 비워 둬야 해요. 광고를 그리는 건 SDK가 해요.
 * - 광고를 그릴 수 없으면 영역을 숨겨서 빈 박스가 남지 않게 해요. (초기화 실패·재고 부족·1005·렌더 실패)
 * - 언마운트 시 `destroy()`로 배너를 제거해요.
 *
 * 광고가 붙지 않아도 이 컴포넌트는 예약 요청·내역 조회 흐름에 아무 영향을 주지 않아요.
 */
export function AdBanner({ adGroupId = AD_GROUP_IDS.banner }: AdBannerProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [slotState, setSlotState] = useState<SlotState>(() => (isBannerSupported() ? 'loading' : 'hidden'));

  useEffect(() => {
    let cancelled = false;
    let destroy: (() => void) | null = null;
    let renderTimer: number | undefined;

    const hide = () => {
      if (!cancelled) setSlotState('hidden');
    };

    const setup = async () => {
      const ready = await ensureBannerInitialized();
      if (cancelled) return;
      if (!ready) {
        hide();
        return;
      }

      const target = containerRef.current;
      if (!target) {
        hide();
        return;
      }

      try {
        const result = Ads.attachBanner(adGroupId, target, {
          theme: 'auto',
          variant: 'card',
          callbacks: {
            onAdRendered: () => {
              if (cancelled) return;
              if (renderTimer !== undefined) window.clearTimeout(renderTimer);
              setSlotState('visible');
            },
            onNoFill: () => {
              hide();
            },
            onAdFailedToRender: (payload) => {
              // payload.error.code === 1005 이면 광고 운영 정책상 제한된 지면이에요.
              console.warn('[ads] 배너 광고를 그리지 못했어요.', payload?.error?.code ?? '', payload?.error?.message ?? '');
              hide();
            },
          },
        });
        destroy = () => result.destroy();
      } catch (error) {
        console.warn('[ads] 배너 광고를 붙이지 못했어요.', error);
        hide();
        return;
      }

      // 아무 이벤트도 오지 않으면 빈 영역을 남기지 않도록 숨겨요.
      renderTimer = window.setTimeout(() => {
        renderTimer = undefined;
        setSlotState((prev) => (prev === 'visible' ? prev : 'hidden'));
      }, BANNER_RENDER_TIMEOUT_MS);
    };

    void setup();

    return () => {
      cancelled = true;
      if (renderTimer !== undefined) window.clearTimeout(renderTimer);
      if (destroy) {
        try {
          destroy();
        } catch {
          // 제거 중 오류는 무시
        }
      }
    };
  }, [adGroupId]);

  return (
    <div
      ref={containerRef}
      style={{
        width: '100%',
        height: BANNER_SLOT_HEIGHT,
        marginTop: 16,
        // 광고를 그릴 수 없을 때는 자리도 차지하지 않도록 완전히 숨겨요.
        display: slotState === 'hidden' ? 'none' : 'block',
      }}
    />
  );
}
