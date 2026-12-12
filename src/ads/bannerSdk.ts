import { Ads } from '@apps-in-toss/web-framework';

/**
 * 배너 광고 SDK 초기화를 앱 전체에서 한 번만 수행하도록 관리해요.
 *
 * - `Ads.initializeBanner`는 앱(웹뷰)당 한 번만 호출해야 해요. 두 번째 호출은
 *   `[toss-ad] Already initialized.` 에러로 실패해요. (React StrictMode의 effect 2회 실행 대비)
 * - 일반 브라우저처럼 토스 앱이 아닌 환경에서는 `isSupported()`가 false예요.
 *   이때는 조용히 배너를 건너뛰고 앱의 본래 기능은 그대로 동작해요.
 */

type InitState = 'idle' | 'initializing' | 'ready' | 'unsupported' | 'failed';

const INIT_TIMEOUT_MS = 8000;

let initState: InitState = 'idle';
let waiters: Array<(ready: boolean) => void> = [];

function settle(next: InitState, ready: boolean): void {
  initState = next;
  const pending = waiters;
  waiters = [];
  pending.forEach((resolve) => {
    try {
      resolve(ready);
    } catch {
      // 대기자 콜백 오류는 무시
    }
  });
}

export function isBannerSupported(): boolean {
  try {
    return Ads.initializeBanner.isSupported() && Ads.attachBanner.isSupported();
  } catch {
    return false;
  }
}

/** 배너 SDK가 준비되었으면 true를 돌려줘요. 실패해도 예외를 던지지 않아요. */
export function ensureBannerInitialized(): Promise<boolean> {
  if (initState === 'ready') return Promise.resolve(true);
  if (initState === 'unsupported' || initState === 'failed') return Promise.resolve(false);
  if (initState === 'initializing') {
    return new Promise<boolean>((resolve) => {
      waiters.push(resolve);
    });
  }
  if (!isBannerSupported()) {
    initState = 'unsupported';
    return Promise.resolve(false);
  }

  initState = 'initializing';

  return new Promise<boolean>((resolve) => {
    waiters.push(resolve);

    let timer: number | undefined;
    const clearTimer = () => {
      if (timer !== undefined) {
        window.clearTimeout(timer);
        timer = undefined;
      }
    };

    // 초기화 콜백이 끝내 오지 않는 경우에도 화면이 빈 박스로 남지 않게 해요.
    timer = window.setTimeout(() => {
      timer = undefined;
      if (initState === 'initializing') settle('failed', false);
    }, INIT_TIMEOUT_MS);

    try {
      Ads.initializeBanner({
        callbacks: {
          onInitialized: () => {
            clearTimer();
            settle('ready', true);
          },
          onInitializationFailed: (error) => {
            clearTimer();
            console.warn('[ads] 배너 광고 SDK를 초기화하지 못했어요.', error);
            settle('failed', false);
          },
        },
      });
    } catch (error) {
      clearTimer();
      console.warn('[ads] 배너 광고 SDK 초기화 호출이 실패했어요.', error);
      settle('failed', false);
    }
  });
}
