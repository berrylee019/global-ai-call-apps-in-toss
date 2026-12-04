import React from 'react';

export interface ReservationVoucher {
  placeName: string;
  confirmedDateTime: string;
  partySize: number;
  guestNameKo: string;
  guestNameLocal?: string;
  country?: 'JP' | 'US' | 'EU' | 'KR';
  staffNotesKo?: string;
  staffMessageLocal?: string;
  confirmationCode?: string;
}

interface VoucherCardProps {
  voucher: ReservationVoucher;
  onRequestCancel?: () => void;
}

export function VoucherCard({ voucher, onRequestCancel }: VoucherCardProps) {
  const isJapan = !voucher.country || voucher.country === 'JP';

  const localStaffMessage =
    voucher.staffMessageLocal ||
    (isJapan
      ? `予約確認をお願いします。${voucher.confirmedDateTime}、${voucher.partySize}名、名前は「${voucher.guestNameLocal || voucher.guestNameKo}」です。`
      : `Hello, I have a reservation for ${voucher.partySize} at ${voucher.confirmedDateTime} under the name ${voucher.guestNameLocal || voucher.guestNameKo}.`);

  return (
    <section style={styles.card}>
      <div style={styles.badgeRow}>
        <span style={styles.confirmedBadge}>예약 확정</span>
        {voucher.confirmationCode && (
          <span style={styles.codeText}>No. {voucher.confirmationCode}</span>
        )}
      </div>

      <h2 style={styles.placeName}>{voucher.placeName}</h2>

      {/* 한국어 예약 요약 */}
      <div style={styles.infoGrid}>
        <div style={styles.infoRow}>
          <span style={styles.infoLabel}>확정 일시</span>
          <strong style={styles.infoValue}>{voucher.confirmedDateTime}</strong>
        </div>
        <div style={styles.infoRow}>
          <span style={styles.infoLabel}>예약 인원</span>
          <strong style={styles.infoValue}>{voucher.partySize}명</strong>
        </div>
        <div style={styles.infoRow}>
          <span style={styles.infoLabel}>예약자명</span>
          <strong style={styles.infoValue}>
            {voucher.guestNameKo}
            {voucher.guestNameLocal ? ` (${voucher.guestNameLocal})` : ''}
          </strong>
        </div>
        {voucher.staffNotesKo && (
          <div style={styles.infoRow}>
            <span style={styles.infoLabel}>매장 안내</span>
            <span style={styles.infoNote}>{voucher.staffNotesKo}</span>
          </div>
        )}
      </div>

      {/* 매장 직원 제시용 카드 */}
      <div style={styles.staffBox}>
        <div style={styles.staffBoxTitle}>
          {isJapan ? '매장 직원에게 이 화면을 보여주세요 (日本語)' : 'Show this to staff'}
        </div>
        <p style={styles.staffMessage}>{localStaffMessage}</p>
      </div>

      {onRequestCancel && (
        <button type="button" onClick={onRequestCancel} style={styles.cancelBtn}>
          AI로 예약 취소 전화 요청하기
        </button>
      )}
    </section>
  );
}

const styles: Record<string, React.CSSProperties> = {
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: '20px',
    padding: '20px',
    boxShadow: '0 4px 16px rgba(0, 0, 0, 0.06)',
    border: '1px solid #E5E8EB',
  },
  badgeRow: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: '10px',
  },
  confirmedBadge: {
    backgroundColor: '#E8F7EE',
    color: '#0B875B',
    fontSize: '12px',
    fontWeight: 700,
    padding: '5px 10px',
    borderRadius: '999px',
  },
  codeText: {
    fontSize: '12px',
    color: '#8B95A1',
    fontWeight: 600,
  },
  placeName: {
    margin: '0 0 16px',
    fontSize: '20px',
    fontWeight: 700,
    color: '#191F28',
  },
  infoGrid: {
    display: 'flex',
    flexDirection: 'column',
    gap: '10px',
    paddingBottom: '16px',
    borderBottom: '1px dashed #E5E8EB',
  },
  infoRow: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: '12px',
    fontSize: '14px',
  },
  infoLabel: {
    color: '#6B7684',
    flexShrink: 0,
  },
  infoValue: {
    color: '#191F28',
    textAlign: 'right',
  },
  infoNote: {
    color: '#333D4B',
    textAlign: 'right',
    lineHeight: 1.4,
  },
  staffBox: {
    marginTop: '16px',
    padding: '14px',
    borderRadius: '14px',
    backgroundColor: '#F9FAFB',
    border: '1px solid #E5E8EB',
  },
  staffBoxTitle: {
    fontSize: '12px',
    fontWeight: 700,
    color: '#1B64DA',
    marginBottom: '8px',
  },
  staffMessage: {
    margin: 0,
    fontSize: '16px',
    fontWeight: 600,
    lineHeight: 1.5,
    color: '#191F28',
    wordBreak: 'keep-all',
  },
  cancelBtn: {
    width: '100%',
    marginTop: '16px',
    padding: '13px',
    borderRadius: '12px',
    border: '1px solid #FFD6D6',
    backgroundColor: '#FFF5F5',
    color: '#D93025',
    fontSize: '14px',
    fontWeight: 700,
    cursor: 'pointer',
  },
};