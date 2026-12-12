# React + TypeScript + Vite

This template provides a minimal setup to get React working in Vite with HMR and some Oxlint rules.

Currently, two official plugins are available:

- [@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react) uses [Oxc](https://oxc.rs)
- [@vitejs/plugin-react-swc](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react-swc) uses [SWC](https://swc.rs/)

## React Compiler

The React Compiler is not enabled on this template because of its impact on dev & build performances. To add it, see [this documentation](https://react.dev/learn/react-compiler/installation).

## Expanding the Oxlint configuration

If you are developing a production application, we recommend enabling type-aware lint rules by installing `tsrs` and editing `.oxlintrc.json`:

```json
{
  "$schema": "./node_modules/oxlint/configuration_schema.json",
  "plugins": ["react", "typescript", "oxc"],
  "options": {
    "typeAware": true
  },
  "rules": {
    "react/rules-of-hooks": "error",
    "react/only-export-components": ["warn", { "allowConstantExport": true }]
  }
}
```

See the [Oxlint rules documentation](https://oxc.rs/docs/guide/usage/linter/rules) for the full list of rules and categories.

---

## 인앱 광고 (앱인토스 통합 광고 SDK · `Ads` 도메인)

`@apps-in-toss/web-framework` 3.13.0부터 추가된 통합 광고 API(`Ads.initializeBanner`, `Ads.attachBanner`, `Ads.loadFullScreenAd`, `Ads.showFullScreenAd`)로 연동했어요. (`TossAds`·`GoogleAdMob`·함수형 `loadFullScreenAd`는 deprecated라 쓰지 않아요.)

### 배치
- **배너(리스트형)**: 메인 콘텐츠 맨 아래(`<main>`의 마지막 요소)에 배치하고, 예약 요청 화면의 고정 CTA 버튼과는 간격을 뒀어요 (`src/components/AdBanner.tsx`). 컨테이너는 가이드대로 폭 100%·높이 102px이고 안쪽은 비워 둬요.
- **전면형**: ① AI 전화 예약 요청이 성공한 직후, ② '예약 내역' 탭으로 전환할 때만 시도해요. 최소 간격 3분, 한 번에 하나만 로드·노출하고, 요청·조회 기능은 광고를 기다리지 않아요.

### 광고 사전 안내 (심사 요구 사항)
전면 광고는 사용자가 예상하지 못한 시점에 나오면 흐름이 끊겨요. 그래서 광고가 나올 수 있는 지점 **바로 앞 화면에 안내를 먼저 보여 줘요.**
- '예약 내역' 탭 버튼 안에 `광고 후 확인` 배지 + 탭 바 아래 `광고 안내 · ‘예약 내역’을 누르면 짧은 광고가 표시될 수 있어요. 광고가 끝나면 내역이 보여요.` 안내 줄
- 예약 요청 화면의 고정 CTA 버튼 바로 위에 `광고 안내 · 예약 요청을 보내면 짧은 광고가 표시될 수 있어요.` 안내 줄
- 문구는 "표시될 수 있어요"로 적어, 3분 쿨다운으로 광고가 건너뛰어지는 경우에도 틀린 안내가 되지 않게 했어요.

### 광고 그룹 ID 바꾸는 방법 (한 곳만 고치면 돼요)
광고 그룹 ID는 `src/config/ads.ts` 한 파일에서만 관리해요.

| 구분 | 환경변수 | 기본값(실제 운영 광고 그룹 ID) |
| --- | --- | --- |
| 배너(리스트형) | `VITE_TOSS_BANNER_AD_GROUP_ID` | `ait.v2.live.0d692b707ea94651` |
| 전면형 | `VITE_TOSS_INTERSTITIAL_AD_GROUP_ID` | `ait.v2.live.6f59927088044286` |

콘솔에서 발급받은 실제 ID를 `src/config/ads.ts`의 기본값으로 넣어 두었어요. 다른 ID로 바꿔야 하면 ① `.env.local`에 위 환경변수를 넣고 다시 빌드하거나, ② `src/config/ads.ts`의 기본값 문자열만 바꾸면 돼요. **실제 ID로는 테스트하지 마세요**(광고 운영 정책 위반으로 제재될 수 있어요).

### 안정성 처리
- 모든 광고 호출 전에 `isSupported()`로 지원 여부를 먼저 확인해요. 미지원 환경(일반 브라우저·낮은 토스 앱 버전)에서는 조용히 건너뛰어요.
- 배너: SDK 초기화는 앱당 한 번만(중복 호출 방지), 초기화 실패·`onNoFill`·`onAdFailedToRender`(1005 포함)·10초 무응답이면 영역을 숨겨 빈 박스가 남지 않아요.
- 전면: `onError`(1003·1005·네트워크), `failedToShow`를 모두 처리하고, 1005를 받으면 그 세션에서는 다시 요청하지 않아요.
- 언마운트 시 배너 `destroy()`와 모든 구독 해제 함수를 호출해요.

### 로컬 검증
```bash
npx tsc -b           # 타입체크
npx vite build       # 프로덕션 웹 빌드
npx ait build        # .ait 번들 생성 (로그인 없이 로컬에서 동작)
```

> 광고는 토스 앱 안에서만 실제로 노출돼요. 샌드박스는 인앱 광고를 지원하지 않으므로 콘솔 QR 코드로 토스 앱에서 확인해 주세요.
