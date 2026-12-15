import React, { useEffect, useRef, useState } from 'react';
import { VoucherCard, type ReservationVoucher } from './components/VoucherCard';
import { AdBanner } from './components/AdBanner';
import { HomeScreenShareCard } from './components/HomeScreenShareCard';
import { useFullScreenAd } from './ads/useFullScreenAd';
import { AD_GROUP_IDS } from './config/ads';
import { scheduleReviewOnce, trackEvent } from './analytics/tossGrowth';

type TabKey = 'new' | 'history';
type CountryCode = 'JP' | 'US' | 'EU' | 'KR';
type CallStatus = 'QUEUED' | 'DIALING' | 'IN_PROGRESS' | 'COMPLETED' | 'FAILED';
type CallOutcome = 'CONFIRMED' | 'REJECTED' | 'ALTERNATIVE_OFFERED' | 'NO_ANSWER';

interface CallJob {
  jobId: string;
  status: CallStatus;
  outcome?: CallOutcome;
  summary?: string;
  target?: {
    country: CountryCode;
    placeName: string;
    phoneNumber: string;
  };
  result?: {
    confirmed_datetime?: string;
    party_size?: number;
    staff_notes_ko?: string;
    reason?: string;
    alternative_datetime?: string;
  };
  voucher?: ReservationVoucher;
  createdAt?: string;
}

interface InitialRoute {
  tab: TabKey;
  jobId: string | null;
}

const API_BASE_URL =
  (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(/\/$/, '') ||
  'https://symmetrical-guide-g49965j6p67r2vrq9-8080.app.github.dev';
const HISTORY_STORAGE_KEY = 'global_ai_call_history_v1';

function getInitialRoute(): InitialRoute {
  const params = new URLSearchParams(window.location.search);
  const jobId = params.get('jobId');
  const tabParam = params.get('tab');
  const tab: TabKey = tabParam === 'history' ? 'history' : 'new';
  return { tab, jobId };
}

function loadHistory(): CallJob[] {
  try {
    const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as CallJob[]) : [];
  } catch {
    return [];
  }
}

function saveHistoryItem(job: CallJob) {
  const list = loadHistory();
  const idx = list.findIndex((item) => item.jobId === job.jobId);
  const updated =
    idx >= 0
      ? list.map((item, i) => (i === idx ? { ...item, ...job } : item))
      : [{ ...job, createdAt: job.createdAt || new Date().toISOString() }, ...list].slice(0, 20);
  try {
    localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(updated));
  } catch {
    // 스토리지 용량 초과 시 무시
  }
  return updated;
}

export default function App() {
  const initial = getInitialRoute();
  const [activeTab, setActiveTab] = useState<TabKey>(initial.tab);
  const [activeJobId, setActiveJobId] = useState<string | null>(initial.jobId);
  const [activeJob, setActiveJob] = useState<CallJob | null>(null);
  const [history, setHistory] = useState<CallJob[]>(() => loadHistory());

  // 입력 폼 상태
  const [country, setCountry] = useState<CountryCode>('JP');
  const [placeName, setPlaceName] = useState('');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [guestName, setGuestName] = useState('');
  const [dateTime, setDateTime] = useState('');
  const [partySize, setPartySize] = useState('2');
  const [notes, setNotes] = useState('');

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const pollTimerRef = useRef<number | null>(null);

  // 전면형 광고: 예약 요청 완료·내역 전환 같은 자연스러운 지점에서만, 쿨다운(3분)과 중복 방지를 두고 노출해요.
  const { show: showInterstitialAd } = useFullScreenAd({ adGroupId: AD_GROUP_IDS.interstitial });

  // iOS Safari / 모바일 웹뷰 핀치 줌 완전 차단
  useEffect(() => {
    const preventPinchZoom = (e: TouchEvent) => {
      if (e.touches.length > 1) {
        e.preventDefault();
      }
    };
    const preventGesture = (e: Event) => {
      e.preventDefault();
    };

    document.addEventListener('touchmove', preventPinchZoom, { passive: false });
    document.addEventListener('gesturestart', preventGesture);
    document.addEventListener('gesturechange', preventGesture);

    return () => {
      document.removeEventListener('touchmove', preventPinchZoom);
      document.removeEventListener('gesturestart', preventGesture);
      document.removeEventListener('gesturechange', preventGesture);
    };
  }, []);

  // activeJobId 변경 시 상태 폴링 (2.5초 간격)
  useEffect(() => {
    if (!activeJobId) {
      setActiveJob(null);
      return;
    }

    let cancelled = false;

    const fetchStatus = async () => {
      try {
        const res = await fetch(`${API_BASE_URL}/api/v1/calls/${encodeURIComponent(activeJobId)}`);
        if (!res.ok) throw new Error(`상태 조회 실패 (${res.status})`);
        const data = (await res.json()) as CallJob;
        if (cancelled) return;

        setActiveJob(data);
        setHistory(saveHistoryItem(data));
        setErrorMsg(null);

        if (data.status === 'COMPLETED' || data.status === 'FAILED') {
          if (pollTimerRef.current) {
            window.clearInterval(pollTimerRef.current);
            pollTimerRef.current = null;
          }
        }
      } catch (err) {
        if (cancelled) return;
        // 로컬 내역에 저장된 완료 건이 있으면 우선 표시
        const cached = loadHistory().find((item) => item.jobId === activeJobId);
        if (cached) {
          setActiveJob(cached);
        } else {
          setErrorMsg(err instanceof Error ? err.message : '서버와 연결할 수 없습니다.');
        }
      }
    };

    fetchStatus();
    pollTimerRef.current = window.setInterval(fetchStatus, 2500);

    return () => {
      cancelled = true;
      if (pollTimerRef.current) {
        window.clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    };
  }, [activeJobId]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    if (!placeName.trim() || !phoneNumber.trim() || !guestName.trim() || !dateTime) {
      alert('업체명, 전화번호, 희망 일시, 예약자 성함을 모두 입력해 주세요.');
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await fetch(`${API_BASE_URL}/api/v1/calls/reservation`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          target: {
            country,
            placeName: placeName.trim(),
            phoneNumber: phoneNumber.trim(),
          },
          reservation: {
            guestName: guestName.trim(),
            dateTime,
            partySize: Number(partySize) || 2,
            notes: notes.trim(),
          },
        }),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || `예약 요청 실패 (${res.status})`);
      }

      const created = (await res.json()) as { jobId: string; status: CallStatus };
      const initialJob: CallJob = {
        jobId: created.jobId,
        status: created.status || 'DIALING',
        target: { country, placeName: placeName.trim(), phoneNumber: phoneNumber.trim() },
      };

      setActiveJob(initialJob);
      setHistory(saveHistoryItem(initialJob));
      setActiveJobId(created.jobId);
      // 핵심 지표: 예약 요청이 접수된 것만 남겨요. (업체명·전화번호·예약자 이름은 보내지 않아요)
      trackEvent('call_request_submitted', { category: country });
      // 리뷰 요청은 전면 광고가 뜨는 이 순간을 피해 잠깐 뒤에, 세션에 한 번만 시도해요.
      scheduleReviewOnce('call_request_submitted');
      // 예약 요청은 이미 접수됐어요. 광고는 기다리지 않는 fire-and-forget이고, 실패해도 상태 조회는 그대로 진행돼요.
      showInterstitialAd();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '예약 요청 중 오류가 발생했습니다.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleTabChange = (next: TabKey) => {
    if (next === activeTab) return;
    setActiveTab(next);
    // 내역으로 넘어갈 때만 전면 광고를 시도해요. (쿨다운 안에서는 자동으로 건너뜀)
    if (next === 'history') showInterstitialAd();
  };

  const renderStatusLabel = (status?: CallStatus) => {
    switch (status) {
      case 'QUEUED':
        return '발신 준비 중';
      case 'DIALING':
        return '전화 연결 중';
      case 'IN_PROGRESS':
        return 'AI 통화 중';
      case 'COMPLETED':
        return '통화 완료';
      case 'FAILED':
        return '연결 실패';
      default:
        return '상태 확인 중';
    }
  };

  return (
    <div style={styles.appShell}>
      {/* 상단 헤더 */}
      <header style={styles.header}>
        <h1 style={styles.title}>글로벌AI전화예약</h1>
        <span style={styles.creditBadge}>잔여 1회</span>
      </header>

      {/* 탭 네비게이션 */}
      {!activeJobId && (
        <>
          <nav style={styles.tabBar}>
            <button
              type="button"
              onClick={() => handleTabChange('new')}
              style={{
                ...styles.tabBtn,
                ...(activeTab === 'new' ? styles.tabBtnActive : {}),
              }}
            >
              예약 요청
            </button>
            {/* 예약 내역 탭은 누르는 즉시 전면 광고가 나올 수 있어요. 버튼 안에 미리 알려 줘요. */}
            <button
              type="button"
              onClick={() => handleTabChange('history')}
              style={{
                ...styles.tabBtn,
                ...(activeTab === 'history' ? styles.tabBtnActive : {}),
              }}
            >
              <span>예약 내역 ({history.length})</span>
              <span style={styles.tabAdHint}>광고 후 확인</span>
            </button>
          </nav>
          {/* 광고 사전 안내: 전면 광고가 나오는 지점을 누르기 전에 알 수 있도록 탭 바로 아래에 안내해요. */}
          {activeTab === 'new' && (
            <div style={styles.adNotice}>
              <span style={styles.adNoticeBadge}>광고 안내</span>
              <span>‘예약 내역’을 누르면 짧은 광고가 표시될 수 있어요. 광고가 끝나면 내역이 보여요.</span>
            </div>
          )}
        </>
      )}

      {/* 메인 콘텐츠 */}
      <main style={styles.main}>
        {errorMsg && <div style={styles.errorBanner}>{errorMsg}</div>}

        {activeJobId ? (
          activeJob?.outcome === 'CONFIRMED' && activeJob.voucher ? (
            <div style={styles.stack}>
              <VoucherCard
                voucher={activeJob.voucher}
                onRequestCancel={() => {
                  alert('예약 취소 전화 요청 기능은 백엔드 취소 엔드포인트 연동 시 활성화됩니다.');
                }}
              />
              <button
                type="button"
                onClick={() => setActiveJobId(null)}
                style={styles.secondaryBtn}
              >
                홈으로 돌아가기
              </button>
            </div>
          ) : (
            <section style={styles.card}>
              <span style={styles.statusPill}>{renderStatusLabel(activeJob?.status)}</span>
              <h2 style={styles.sectionTitle}>
                {activeJob?.status === 'COMPLETED'
                  ? activeJob.outcome === 'ALTERNATIVE_OFFERED'
                    ? '다른 시간으로 예약이 가능해요'
                    : '예약이 확정되지 않았어요'
                  : activeJob?.status === 'FAILED'
                    ? '전화 연결에 실패했어요'
                    : 'AI 비서가 전화를 걸고 있어요'}
              </h2>

              <p style={styles.helperText}>
                요청 번호: <strong>{activeJobId}</strong>
                {activeJob?.target?.placeName && (
                  <>
                    <br />
                    매장명: <strong>{activeJob.target.placeName}</strong>
                  </>
                )}
              </p>

              {activeJob?.result?.reason && (
                <div style={styles.resultBox}>
                  <strong>안내 내용:</strong> {activeJob.result.reason}
                  {activeJob.result.alternative_datetime && (
                    <div style={{ marginTop: '6px' }}>
                      <strong>가능한 대안 시간:</strong> {activeJob.result.alternative_datetime}
                    </div>
                  )}
                </div>
              )}

              {activeJob?.status !== 'COMPLETED' && activeJob?.status !== 'FAILED' && (
                <p style={{ ...styles.helperText, marginTop: '10px' }}>
                  화면을 나가도 AI가 예약을 마친 뒤 결과를 저장합니다.
                </p>
              )}

              <button
                type="button"
                onClick={() => setActiveJobId(null)}
                style={styles.secondaryBtn}
              >
                홈으로 돌아가기
              </button>
            </section>
          )
        ) : activeTab === 'new' ? (
          <form onSubmit={handleSubmit} style={styles.form}>
            {/* 국가 선택 */}
            <div style={styles.card}>
              <label style={styles.label}>통화 국가</label>
              <div style={styles.countryGrid}>
                {(
                  [
                    { code: 'JP', label: '🇯🇵 일본' },
                    { code: 'US', label: '🇺🇸 미국' },
                    { code: 'EU', label: '🇪🇺 유럽' },
                    { code: 'KR', label: '🇰🇷 한국' },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.code}
                    type="button"
                    onClick={() => setCountry(item.code)}
                    style={{
                      ...styles.countryBtn,
                      ...(country === item.code ? styles.countryBtnActive : {}),
                    }}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            {/* 매장 및 예약 정보 */}
            <div style={styles.card}>
              <label style={styles.label}>식당·매장 이름</label>
              <input
                type="text"
                value={placeName}
                onChange={(e) => setPlaceName(e.target.value)}
                placeholder="예: 야키니쿠 점보 본점"
                style={styles.input}
              />

              <label style={styles.label}>매장 전화번호</label>
              <input
                type="tel"
                inputMode="tel"
                value={phoneNumber}
                onChange={(e) => setPhoneNumber(e.target.value)}
                placeholder={country === 'JP' ? '예: +81-3-1234-5678' : '예: 02-1234-5678'}
                style={styles.input}
              />

              <div style={styles.row}>
                <div style={{ flex: 2 }}>
                  <label style={styles.label}>희망 일시</label>
                  <input
                    type="datetime-local"
                    value={dateTime}
                    onChange={(e) => setDateTime(e.target.value)}
                    style={styles.input}
                  />
                </div>
                <div style={{ flex: 1 }}>
                  <label style={styles.label}>인원(명)</label>
                  <input
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={20}
                    value={partySize}
                    onChange={(e) => setPartySize(e.target.value)}
                    style={styles.input}
                  />
                </div>
              </div>

              <label style={styles.label}>예약자 성함 (한국어 입력)</label>
              <input
                type="text"
                value={guestName}
                onChange={(e) => setGuestName(e.target.value)}
                placeholder="현지어(카타카나/영문)로 자동 변환됩니다"
                style={styles.input}
              />

              <label style={styles.label}>요청사항 (선택)</label>
              <textarea
                rows={2}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="예: 금연석 희망, 아기 의자 1개 필요"
                style={{ ...styles.input, resize: 'none' }}
              />
            </div>

            <div style={styles.notice}>
              통화 시작 시 AI 비서임을 밝히며, 부재중·연결 실패 시 이용권은 자동 복구됩니다.
            </div>

            {/* 하단 고정 CTA */}
            <div style={styles.bottomBar}>
              {/* 요청 접수 직후 전면 광고가 나올 수 있음을 버튼 바로 위에서 미리 알려요. */}
              {!isSubmitting && (
                <p style={styles.ctaAdNotice}>
                  <span style={styles.adNoticeBadge}>광고 안내</span>
                  <span>예약 요청을 보내면 짧은 광고가 표시될 수 있어요.</span>
                </p>
              )}
              <button type="submit" disabled={isSubmitting} style={styles.primaryBtn}>
                {isSubmitting ? '전화 연결 요청 중...' : 'AI 전화 예약 요청하기'}
              </button>
            </div>
          </form>
        ) : (
          <section style={styles.stack}>
            {history.length === 0 ? (
              <div style={styles.card}>
                <h2 style={styles.sectionTitle}>최근 예약 내역</h2>
                <p style={styles.helperText}>아직 진행한 AI 전화 예약 내역이 없습니다.</p>
              </div>
            ) : (
              history.map((item) => (
                <button
                  key={item.jobId}
                  type="button"
                  onClick={() => setActiveJobId(item.jobId)}
                  style={styles.historyCard}
                >
                  <div style={styles.historyTop}>
                    <strong style={styles.historyPlace}>
                      {item.target?.placeName || item.voucher?.placeName || item.jobId}
                    </strong>
                    <span style={styles.statusPill}>
                      {item.outcome === 'CONFIRMED' ? '예약 확정' : renderStatusLabel(item.status)}
                    </span>
                  </div>
                  <span style={styles.historyMeta}>
                    {item.summary || `요청 번호: ${item.jobId}`}
                  </span>
                </button>
              ))
            )}
          </section>
        )}

        {/* 홈 화면 추가·공유 안내: 화면 맨 아래, 배너 위에 둡니다. (진입 직후 자동 팝업 아님) */}
        <HomeScreenShareCard />

        {/* 배너 광고: 콘텐츠 맨 아래, 고정 CTA와 간격을 두고 배치 */}
        <AdBanner />
      </main>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  appShell: {
    minHeight: '100vh',
    maxWidth: '480px',
    margin: '0 auto',
    display: 'flex',
    flexDirection: 'column',
    backgroundColor: '#F2F4F6',
  },
  header: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: 'calc(16px + env(safe-area-inset-top)) 20px 12px',
    backgroundColor: '#FFFFFF',
  },
  title: {
    margin: 0,
    fontSize: '19px',
    fontWeight: 700,
    color: '#191F28',
  },
  creditBadge: {
    backgroundColor: '#E8F3FF',
    color: '#1B64DA',
    fontSize: '13px',
    fontWeight: 700,
    padding: '5px 10px',
    borderRadius: '999px',
  },
  tabBar: {
    display: 'flex',
    backgroundColor: '#FFFFFF',
    borderBottom: '1px solid #E5E8EB',
    padding: '0 16px',
  },
  tabBtn: {
    flex: 1,
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: '3px',
    padding: '10px 0',
    border: 'none',
    backgroundColor: 'transparent',
    fontSize: '15px',
    fontWeight: 600,
    color: '#8B95A1',
    borderBottom: '2px solid transparent',
    cursor: 'pointer',
  },
  tabBtnActive: {
    color: '#191F28',
    borderBottomColor: '#191F28',
  },
  // 탭 버튼 안의 작은 광고 안내 배지 (예: 광고 후 확인)
  tabAdHint: {
    display: 'inline-block',
    padding: '1px 7px',
    borderRadius: '999px',
    backgroundColor: '#E8F3FF',
    color: '#1B64DA',
    fontSize: '10px',
    fontWeight: 700,
    lineHeight: 1.4,
  },
  // 전면 광고가 나오는 지점 위에 두는 사전 안내 줄
  adNotice: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '8px',
    padding: '8px 20px',
    backgroundColor: '#F9FAFB',
    borderBottom: '1px solid #E5E8EB',
    fontSize: '12px',
    lineHeight: 1.4,
    color: '#4E5968',
  },
  adNoticeBadge: {
    flexShrink: 0,
    display: 'inline-block',
    padding: '2px 7px',
    borderRadius: '999px',
    backgroundColor: '#E8F3FF',
    color: '#1B64DA',
    fontSize: '11px',
    fontWeight: 700,
    lineHeight: 1.4,
  },
  // 고정 CTA 버튼 바로 위 광고 안내
  ctaAdNotice: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '8px',
    margin: '0 0 8px',
    fontSize: '12px',
    lineHeight: 1.4,
    color: '#4E5968',
  },
  main: {
    flex: 1,
    padding: '16px 16px calc(140px + env(safe-area-inset-bottom))',
  },
  stack: {
    display: 'flex',
    flexDirection: 'column',
    gap: '12px',
  },
  form: {
    display: 'flex',
    flexDirection: 'column',
    gap: '12px',
  },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: '18px',
    padding: '18px',
    boxShadow: '0 2px 8px rgba(0, 0, 0, 0.03)',
  },
  label: {
    display: 'block',
    fontSize: '13px',
    fontWeight: 600,
    color: '#4E5968',
    marginBottom: '6px',
    marginTop: '12px',
  },
  countryGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(4, 1fr)',
    gap: '8px',
    marginTop: '4px',
  },
  countryBtn: {
    padding: '10px 4px',
    borderRadius: '10px',
    border: '1px solid #E5E8EB',
    backgroundColor: '#F9FAFB',
    fontSize: '13px',
    fontWeight: 600,
    color: '#4E5968',
    cursor: 'pointer',
  },
  countryBtnActive: {
    borderColor: '#3182F6',
    backgroundColor: '#E8F3FF',
    color: '#1B64DA',
  },
  // iOS 입력창 자동 확대 방지를 위해 fontSize 16px 고정
  input: {
    width: '100%',
    padding: '12px 14px',
    borderRadius: '12px',
    border: '1px solid #E5E8EB',
    fontSize: '16px',
    color: '#191F28',
    backgroundColor: '#FFFFFF',
    outline: 'none',
  },
  row: {
    display: 'flex',
    gap: '10px',
  },
  notice: {
    fontSize: '12px',
    color: '#6B7684',
    lineHeight: 1.5,
    padding: '0 4px',
  },
  errorBanner: {
    backgroundColor: '#FFF5F5',
    border: '1px solid #FFD6D6',
    color: '#D93025',
    fontSize: '13px',
    fontWeight: 600,
    padding: '12px 14px',
    borderRadius: '12px',
    marginBottom: '12px',
  },
  resultBox: {
    marginTop: '14px',
    padding: '12px 14px',
    borderRadius: '12px',
    backgroundColor: '#F9FAFB',
    fontSize: '14px',
    lineHeight: 1.5,
    color: '#333D4B',
  },
  bottomBar: {
    position: 'fixed',
    left: 0,
    right: 0,
    bottom: 0,
    maxWidth: '480px',
    margin: '0 auto',
    padding: '12px 16px calc(16px + env(safe-area-inset-bottom))',
    backgroundColor: '#FFFFFF',
    borderTop: '1px solid #F2F4F6',
  },
  primaryBtn: {
    width: '100%',
    padding: '15px',
    borderRadius: '14px',
    border: 'none',
    backgroundColor: '#3182F6',
    color: '#FFFFFF',
    fontSize: '16px',
    fontWeight: 700,
    cursor: 'pointer',
  },
  secondaryBtn: {
    width: '100%',
    marginTop: '16px',
    padding: '13px',
    borderRadius: '12px',
    border: '1px solid #D1D6DB',
    backgroundColor: '#FFFFFF',
    color: '#333D4B',
    fontSize: '15px',
    fontWeight: 600,
    cursor: 'pointer',
  },
  statusPill: {
    display: 'inline-block',
    backgroundColor: '#E8F3FF',
    color: '#1B64DA',
    fontSize: '12px',
    fontWeight: 700,
    padding: '4px 10px',
    borderRadius: '999px',
    marginBottom: '10px',
  },
  sectionTitle: {
    margin: '0 0 8px',
    fontSize: '18px',
    fontWeight: 700,
    color: '#191F28',
  },
  helperText: {
    margin: 0,
    fontSize: '14px',
    lineHeight: 1.6,
    color: '#6B7684',
  },
  historyCard: {
    width: '100%',
    textAlign: 'left',
    backgroundColor: '#FFFFFF',
    border: '1px solid #E5E8EB',
    borderRadius: '16px',
    padding: '16px',
    cursor: 'pointer',
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
  },
  historyTop: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: '8px',
  },
  historyPlace: {
    fontSize: '16px',
    color: '#191F28',
  },
  historyMeta: {
    fontSize: '13px',
    color: '#6B7684',
  },
};