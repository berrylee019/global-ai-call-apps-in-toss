import { useCallback, useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';

/**
 * '홈 화면에 추가하기' 안내 + 공식 공유 링크 카드
 *
 * 앱인토스 SDK 3.13.0(`@apps-in-toss/web-framework`)에는 '홈 화면에 추가하기'를 코드로
 * 호출하는 API가 없어요. (타입 정의에 해당 도메인이 없음 — 2026-12-15 확인)
 * 그래서 토스 앱 우측 상단 `···` 메뉴의 '홈 화면에 추가하기' 안내와,
 * 콘솔에서 발급받은 공식 공유 링크 복사/공유 버튼을 한 카드에 담았어요.
 *
 * - 앱 진입 직후 자동으로 뜨는 팝업·바텀시트가 아니에요. 화면 안에 항상 있는 카드이고,
 *   버튼은 사용자가 직접 눌렀을 때만 동작해요. (심사 반려 사유 예방)
 * - 공유 시트가 없는 환경에서는 링크 복사로 대신해요. (navigator.share → 클립보드)
 */

/** 앱인토스 콘솔에서 발급받은 공식 공유 링크 */
export const SHARE_LINK = 'https://tossminiapp.com/s/nlK0bdwC';

const SHARE_TITLE = '글로벌AI전화예약';
const SHARE_TEXT = '해외 식당·호텔 예약을 AI가 현지 언어로 전화해 확인해 드려요.';

type Status = 'idle' | 'copied' | 'shared' | 'failed';

/** 텍스트를 클립보드에 넣어요. 브라우저 API → 토스 SDK → textarea 순서로 시도해요. */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // 아래 대체 방법으로 넘어가요.
  }

  try {
    const { Clipboard } = await import('@apps-in-toss/web-framework');
    if (typeof Clipboard?.setText === 'function') {
      await Clipboard.setText(text);
      return true;
    }
  } catch {
    // 아래 대체 방법으로 넘어가요.
  }

  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.top = '-1000px';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

interface HomeScreenShareCardProps {
  /** 좁은 화면 아래에 붙일 때: 접힌 한 줄로 시작해요. */
  compact?: boolean;
}

export function HomeScreenShareCard({ compact = false }: HomeScreenShareCardProps) {
  const [open, setOpen] = useState(!compact);
  const [status, setStatus] = useState<Status>('idle');
  const timerRef = useRef<number | undefined>(undefined);

  useEffect(
    () => () => {
      if (timerRef.current !== undefined) window.clearTimeout(timerRef.current);
    },
    [],
  );

  const flash = useCallback((next: Status) => {
    setStatus(next);
    if (timerRef.current !== undefined) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setStatus('idle'), 3200);
  }, []);

  const handleCopy = useCallback(async () => {
    flash((await copyText(SHARE_LINK)) ? 'copied' : 'failed');
  }, [flash]);

  const handleShare = useCallback(async () => {
    const nav = typeof navigator === 'undefined' ? undefined : (navigator as Navigator & { share?: (data?: ShareData) => Promise<void> });
    if (nav && typeof nav.share === 'function') {
      try {
        await nav.share({ title: SHARE_TITLE, text: SHARE_TEXT, url: SHARE_LINK });
        flash('shared');
        return;
      } catch (error) {
        // 사용자가 공유 창을 그냥 닫은 경우에는 아무 안내도 하지 않아요.
        if (error && typeof error === 'object' && (error as { name?: string }).name === 'AbortError') return;
      }
    }
    await handleCopy();
  }, [flash, handleCopy]);

  if (!open) {
    return (
      <button type="button" style={styles.dock} onClick={() => setOpen(true)} aria-expanded={false}>
        <span>홈 화면에 추가 · 공유하기</span>
        <span aria-hidden="true" style={styles.dockChevron}>
          ⌄
        </span>
      </button>
    );
  }

  return (
    <section style={styles.card} aria-label="홈 화면에 추가와 공유 안내">
      <p style={styles.title}>홈 화면에 추가하고 친구에게도 알려 주세요</p>
      <p style={styles.body}>
        토스 화면 오른쪽 위 <b>···</b> 를 누르고 <b>홈 화면에 추가하기</b>를 고르면 홈 화면 아이콘으로 바로 열 수 있어요.
      </p>

      <div style={styles.buttonRow}>
        <button type="button" style={styles.primaryButton} onClick={() => void handleCopy()}>
          공유 링크 복사
        </button>
        <button type="button" style={styles.secondaryButton} onClick={() => void handleShare()}>
          공유하기
        </button>
      </div>

      <p style={styles.link}>{SHARE_LINK}</p>
      <p style={styles.status} role="status" aria-live="polite">
        {status === 'copied' ? '공유 링크를 복사했어요.' : null}
        {status === 'shared' ? '공유했어요. 고마워요!' : null}
        {status === 'failed' ? '복사하지 못했어요. 위 주소를 길게 눌러 직접 복사해 주세요.' : null}
      </p>

      {compact ? (
        <button type="button" style={styles.collapseButton} onClick={() => setOpen(false)}>
          접기
        </button>
      ) : null}
    </section>
  );
}

const styles: Record<string, CSSProperties> = {
  card: {
    display: 'flex',
    flexDirection: 'column',
    gap: 10,
    marginTop: 16,
    padding: '18px 18px 16px',
    borderRadius: 18,
    backgroundColor: '#FFFFFF',
    boxShadow: '0 2px 8px rgba(0, 0, 0, 0.03)',
    // 화면이 짧은 기기에서 펼친 카드가 잘리지 않게 해요. (접힌 카드에서 펼칠 때만 의미가 있어요)
    maxHeight: '52vh',
    overflowY: 'auto',
  },
  title: {
    margin: 0,
    fontSize: 15,
    fontWeight: 700,
    color: '#191F28',
    lineHeight: 1.4,
  },
  body: {
    margin: 0,
    fontSize: 13,
    lineHeight: 1.55,
    color: '#6B7684',
  },
  buttonRow: {
    display: 'flex',
    gap: 8,
  },
  primaryButton: {
    flex: 1,
    padding: '11px 12px',
    borderRadius: 12,
    border: 'none',
    backgroundColor: '#E8F3FF',
    color: '#1B64DA',
    fontSize: 14,
    fontWeight: 700,
    cursor: 'pointer',
  },
  secondaryButton: {
    flex: 1,
    padding: '11px 12px',
    borderRadius: 12,
    border: 'none',
    backgroundColor: '#F2F4F6',
    color: '#4E5968',
    fontSize: 14,
    fontWeight: 700,
    cursor: 'pointer',
  },
  link: {
    margin: 0,
    fontSize: 12,
    color: '#8B95A1',
    wordBreak: 'break-all',
  },
  status: {
    margin: 0,
    minHeight: 16,
    fontSize: 12,
    fontWeight: 600,
    color: '#1B64DA',
  },
  dock: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    width: '100%',
    padding: '10px 12px',
    border: 'none',
    borderTop: '1px solid #F2F4F6',
    backgroundColor: '#FFFFFF',
    color: '#4E5968',
    fontSize: 13,
    fontWeight: 600,
    cursor: 'pointer',
  },
  dockChevron: {
    fontSize: 12,
    color: '#8B95A1',
  },
  collapseButton: {
    alignSelf: 'flex-end',
    padding: '4px 2px',
    border: 'none',
    backgroundColor: 'transparent',
    color: '#8B95A1',
    fontSize: 12,
    fontWeight: 600,
    cursor: 'pointer',
  },
};
