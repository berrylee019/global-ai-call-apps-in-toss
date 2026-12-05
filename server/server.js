import 'dotenv/config';
import http from 'http';
import express from 'express';
import twilio from 'twilio';
import { WebSocketServer, WebSocket } from 'ws';

const app = express();
app.set('trust proxy', 1);
const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });

const PORT = process.env.PORT || 8080;
const PUBLIC_SERVER_URL = (process.env.PUBLIC_SERVER_URL || '').replace(/\/$/, '');
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || '';
const GEMINI_LIVE_MODEL = process.env.GEMINI_LIVE_MODEL || 'models/gemini-2.5-flash-native-audio-latest';

const IS_MOCK_MODE =
  process.env.MOCK_MODE === 'true' ||
  !process.env.TWILIO_ACCOUNT_SID ||
  !process.env.TWILIO_AUTH_TOKEN ||
  !process.env.TWILIO_PHONE_NUMBER ||
  !GEMINI_API_KEY;

const twilioClient = !IS_MOCK_MODE
  ? twilio(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN)
  : null;

// CORS 허용
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

app.use(express.json());
app.use(express.urlencoded({ extended: false }));

app.use((req, res, next) => {
  console.log(`[${new Date().toLocaleTimeString()}] ${req.method} ${req.url}`);
  next();
});

// 메모리 내 예약 작업 저장소
const jobs = new Map();

// ==========================================
// 오디오 변환 유틸리티 (Twilio μ-law 8kHz <-> Gemini PCM 16kHz/24kHz)
// ==========================================
const MULAW_BIAS = 0x84;
const MULAW_MAX = 32635;

function mulawToPcm16Sample(uVal) {
  uVal = ~uVal & 0xff;
  const sign = uVal & 0x80;
  const exponent = (uVal >> 4) & 0x07;
  const mantissa = uVal & 0x0f;
  let sample = ((mantissa << 3) + MULAW_BIAS) << exponent;
  sample -= MULAW_BIAS;
  return sign ? -sample : sample;
}

function pcm16ToMulawSample(sample) {
  const sign = (sample >> 8) & 0x80;
  if (sign !== 0) sample = -sample;
  if (sample > MULAW_MAX) sample = MULAW_MAX;
  sample += MULAW_BIAS;
  let exponent = 7;
  for (let expMask = 0x4000; (sample & expMask) === 0 && exponent > 0; exponent--, expMask >>= 1) {}
  const mantissa = (sample >> (exponent + 3)) & 0x0f;
  return ~(sign | (exponent << 4) | mantissa) & 0xff;
}

// Twilio(μ-law 8kHz) -> Gemini(PCM16 16kHz)
function mulaw8kToPcm16k(mulawBase64) {
  const mulawBuf = Buffer.from(mulawBase64, 'base64');
  const pcm16k = Buffer.alloc(mulawBuf.length * 4); // 2x upsample * 2 bytes
  for (let i = 0; i < mulawBuf.length; i++) {
    const sample = mulawToPcm16Sample(mulawBuf[i]);
    const nextSample = i + 1 < mulawBuf.length ? mulawToPcm16Sample(mulawBuf[i + 1]) : sample;
    const midSample = (sample + nextSample) >> 1;
    pcm16k.writeInt16LE(sample, i * 4);
    pcm16k.writeInt16LE(midSample, i * 4 + 2);
  }
  return pcm16k.toString('base64');
}

// Gemini(PCM16 24kHz) -> Twilio(μ-law 8kHz)
function pcm24kToMulaw8k(pcmBase64) {
  const pcmBuf = Buffer.from(pcmBase64, 'base64');
  const sampleCount = Math.floor(pcmBuf.length / 2);
  const outCount = Math.floor(sampleCount / 3); // 24kHz -> 8kHz (3:1 downsample)
  const mulawBuf = Buffer.alloc(outCount);
  for (let i = 0; i < outCount; i++) {
    const sample = pcmBuf.readInt16LE(i * 3 * 2);
    mulawBuf[i] = pcm16ToMulawSample(sample);
  }
  return mulawBuf.toString('base64');
}

// ==========================================
// 1. 헬스 체크
// ==========================================
app.get('/', (req, res) => {
  res.json({
    ok: true,
    service: 'AI Phone Bridge',
    mockMode: IS_MOCK_MODE,
  });
});

// ==========================================
// 2. 예약 요청 접수 및 Twilio 전화 발신 (POST)
// ==========================================

// --- Twilio 요금 폭탄 방지: 발신 횟수 제한 ---
const ipCallHistory = new Map();
const globalCallHistory = [];
const IP_WINDOW_MS = 10 * 60 * 1000;      // 10분
const IP_MAX_CALLS = 3;                   // IP당 10분 최대 3회
const GLOBAL_WINDOW_MS = 60 * 60 * 1000;  // 1시간
const GLOBAL_MAX_CALLS = 30;              // 전체 1시간 최대 30회

function callRateLimiter(req, res, next) {
  const now = Date.now();
  const ip = req.ip || req.socket.remoteAddress || 'unknown';

  // 전체 상한 체크
  while (globalCallHistory.length > 0 && now - globalCallHistory[0] > GLOBAL_WINDOW_MS) {
    globalCallHistory.shift();
  }
  if (globalCallHistory.length >= GLOBAL_MAX_CALLS) {
    return res.status(429).json({
      error: '현재 예약 통화 요청이 많아 잠시 후 다시 시도해 주세요.',
    });
  }

  // IP별 상한 체크
  const history = (ipCallHistory.get(ip) || []).filter((ts) => now - ts <= IP_WINDOW_MS);
  if (history.length >= IP_MAX_CALLS) {
    return res.status(429).json({
      error: '단시간에 너무 많은 통화를 요청했습니다. 10분 후 다시 시도해 주세요.',
    });
  }

  history.push(now);
  ipCallHistory.set(ip, history);
  globalCallHistory.push(now);
  next();
}
app.use('/api/v1/calls/reservation', (req, res, next) => {
  if (req.method === 'POST') return callRateLimiter(req, res, next);
  next();
});

app.post('/api/v1/calls/reservation', async (req, res) => {
  const { target, reservation } = req.body || {};

  if (!target?.placeName || !target?.phoneNumber || !reservation?.guestName) {
    return res.status(400).json({ error: '매장명, 전화번호, 예약자 성함은 필수입니다.' });
  }

  const jobId = `call_${Date.now()}`;
  const country = target.country || 'JP';
  const partySize = Number(reservation.partySize) || 2;
  const formattedDateTime = (reservation.dateTime || '').replace('T', ' ');

  const initialJob = {
    jobId,
    status: 'DIALING',
    outcome: null,
    statusMessage: 'AI 비서가 매장에 전화를 걸고 있어요...',
    target,
    reservation: { ...reservation, partySize, formattedDateTime },
    voucher: null,
    createdAt: new Date().toISOString(),
  };

  jobs.set(jobId, initialJob);

  // Mock 모드 fallback
  if (IS_MOCK_MODE) {
    setTimeout(() => {
      const cur = jobs.get(jobId);
      if (cur) jobs.set(jobId, { ...cur, status: 'IN_PROGRESS', statusMessage: '매장 직원과 통화 중입니다...' });
    }, 3000);

    setTimeout(() => {
      const cur = jobs.get(jobId);
      if (!cur) return;
      const isJapan = country === 'JP';
      jobs.set(jobId, {
        ...cur,
        status: 'COMPLETED',
        outcome: 'CONFIRMED',
        statusMessage: '예약이 확정되었습니다!',
        voucher: {
          placeName: target.placeName,
          confirmedDateTime: formattedDateTime,
          partySize,
          guestNameKo: reservation.guestName,
          guestNameLocal: reservation.guestName,
          country,
          staffNotesKo: reservation.notes ? `요청사항 전달 완료 (${reservation.notes})` : '예약 시간 10분 전까지 도착해 주세요.',
          staffMessageLocal: isJapan
            ? `予約確認をお願いします。${formattedDateTime}、${partySize}名、名前は「${reservation.guestName}」です。`
            : `Hello, I have a reservation for ${partySize} at ${formattedDateTime} under the name ${reservation.guestName}.`,
          confirmationCode: `GAC-${String(Date.now()).slice(-6)}`,
        },
      });
    }, 6000);

    return res.status(200).json({ jobId, status: initialJob.status, statusMessage: initialJob.statusMessage });
  }

  // 실제 Twilio 전화 발신
  try {
    if (!PUBLIC_SERVER_URL) {
      throw new Error('PUBLIC_SERVER_URL이 server/.env에 설정되지 않았습니다.');
    }

    const call = await twilioClient.calls.create({
      to: target.phoneNumber.replace(/[^+\d]/g, ''),
      from: process.env.TWILIO_PHONE_NUMBER,
      url: `${PUBLIC_SERVER_URL}/twiml/${jobId}`,
      statusCallback: `${PUBLIC_SERVER_URL}/twilio-status/${jobId}`,
      statusCallbackEvent: ['ringing', 'answered', 'completed'],
      timeLimit: 180,
    });

    console.log(`[TWILIO] 발신 시작: jobId=${jobId}, callSid=${call.sid}`);
    jobs.set(jobId, { ...initialJob, callSid: call.sid });

    return res.status(200).json({
      jobId,
      status: initialJob.status,
      statusMessage: initialJob.statusMessage,
    });
  } catch (err) {
    console.error('[TWILIO] 발신 오류:', err.message);
    jobs.set(jobId, {
      ...initialJob,
      status: 'FAILED',
      statusMessage: `전화 발신 실패: ${err.message}`,
    });
    return res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 3. 예약 상태 폴링 조회 (GET)
// ==========================================
app.get('/api/v1/calls/:jobId', (req, res) => {
  const job = jobs.get(req.params.jobId);
  if (!job) return res.status(404).json({ error: '예약 작업을 찾을 수 없습니다.' });
  return res.status(200).json(job);
});

// ==========================================
// 4. Twilio TwiML 응답 (WebSocket Media Stream 연결)
// ==========================================
app.post('/twiml/:jobId', (req, res) => {
  const { jobId } = req.params;
  const wsUrl = PUBLIC_SERVER_URL.replace(/^http/, 'ws') + `/media-stream/${jobId}`;

  const twiml = `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Connect>
    <Stream url="${wsUrl}" />
  </Connect>
</Response>`;

  res.type('text/xml').send(twiml);
});

// ==========================================
// 5. Twilio 통화 상태 콜백
// ==========================================
app.post('/twilio-status/:jobId', (req, res) => {
  const { jobId } = req.params;
  const { CallStatus } = req.body || {};
  const job = jobs.get(jobId);

  console.log(`[TWILIO STATUS] ${jobId} -> ${CallStatus}`);

  if (job) {
    if (CallStatus === 'in-progress') {
      jobs.set(jobId, { ...job, status: 'IN_PROGRESS', statusMessage: '매장 직원과 AI 비서가 통화 중입니다...' });
    } else if (['busy', 'failed', 'no-answer', 'canceled'].includes(CallStatus)) {
      jobs.set(jobId, { ...job, status: 'FAILED', statusMessage: `통화 연결 실패 (${CallStatus})` });
    } else if (CallStatus === 'completed' && job.status !== 'COMPLETED') {
      jobs.set(jobId, {
        ...job,
        status: 'COMPLETED',
        outcome: job.outcome || 'REJECTED',
        statusMessage: '통화가 종료되었습니다.',
      });
    }
  }

  res.sendStatus(200);
});

// ==========================================
// 6. WebSocket 업그레이드 및 Twilio <-> Gemini Live 브릿지
// ==========================================
server.on('upgrade', (request, socket, head) => {
  const match = request.url?.match(/^\/media-stream\/([^/?]+)/);
  if (!match) {
    socket.destroy();
    return;
  }

  wss.handleUpgrade(request, socket, head, (ws) => {
    handleMediaStream(ws, match[1]);
  });
});

function handleMediaStream(twilioWs, jobId) {
  const job = jobs.get(jobId);
  if (!job) {
    twilioWs.close();
    return;
  }

  console.log(`[WS] Media Stream 연결됨: ${jobId}`);
  let streamSid = null;

  const langMap = { JP: '일본어', US: '영어', KR: '한국어' };
  const targetLang = langMap[job.target.country] || '영어';
  const normalizedPhone = (job.target.phoneNumber || '').replace(/[^+\d]/g, '');
  const isJapan = job.target.country === 'JP' || normalizedPhone.startsWith('+81');
  const jpGuide = isJapan
    ? `

[일본 식당 예약 전용 지침]
- 반드시 정중하고 자연스러운 일본어 경어(丁寧語・敬語)로만 대화하세요.
- 첫 인사는 "お忙しいところ恐れ入ります。予約のお願いでお電話いたしました。"처럼 간결하고 예의 바르게 시작하세요.
- 매장 직원이 일본 내 연락처를 물으면 "韓国からの旅行客のため日本の電話番号がございません。お名前での登録をお願いできますでしょうか？"라고 정중히 안내하세요.
- 코스/단품이나 알레르기 여부를 물으면 요청사항을 기준으로 답하고, 별도 기재가 없으면 "席のみの予約で、アレルギーは特にありません。"으로 응대하세요.
- 예약 확정 시 complete_reservation의 staffMessageLocal은 현장 직원에게 보여줄 일본어 확인 문구로, staffNotesKo는 한국어 요약으로 정확히 기록하세요.`
    : '';

  const geminiUrl = `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${GEMINI_API_KEY}`;
  const geminiWs = new WebSocket(geminiUrl);

  geminiWs.on('open', () => {
    console.log(`[GEMINI] Live API 연결됨: ${jobId}`);

    const systemInstruction = `당신은 고객을 대신해 전화를 거는 정중한 AI 예약 비서입니다.
반드시 ${targetLang}로 자연스럽고 간결하게 대화하세요.
예약 정보:
- 매장명: ${job.target.placeName}
- 희망 일시: ${job.reservation.formattedDateTime}
- 인원: ${job.reservation.partySize}명
- 예약자 성함: ${job.reservation.guestName}
- 요청사항: ${job.reservation.notes || '없음'}

상대방이 전화를 받으면 인사와 함께 위 정보로 예약을 요청하세요.
상대방이 예약 가능 또는 확정 의사를 밝히면, 작별 인사를 하기 전에 반드시 최우선으로 complete_reservation 함수(outcome: "CONFIRMED")를 즉시 호출하세요. 함수 호출 응답을 받은 뒤에 정중하게 감사 인사를 하고 통화를 마무리하세요.${jpGuide}`;

    const setupMsg = {
      setup: {
        model: GEMINI_LIVE_MODEL,
        realtimeInputConfig: {
        automaticActivityDetection: {
          disabled: false,
          startOfSpeechSensitivity: 'START_SENSITIVITY_HIGH',
          endOfSpeechSensitivity: 'END_SENSITIVITY_HIGH',
          prefixPaddingMs: 100,
          silenceDurationMs: 350
        }
      },
      generationConfig: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Aoede' } },
          },
        },
        systemInstruction: {
          parts: [{ text: systemInstruction }],
        },
        tools: [
          {
            functionDeclarations: [
              {
                name: 'complete_reservation',
                description: '예약 결과를 확정하여 시스템에 기록합니다.',
                parameters: {
                  type: 'OBJECT',
                  properties: {
                    outcome: {
                      type: 'STRING',
                      enum: ['CONFIRMED', 'ALTERNATIVE_OFFERED', 'REJECTED'],
                      description: '예약 최종 결과',
                    },
                    confirmedDateTime: { type: 'STRING', description: '확정된 날짜와 시간' },
                    staffNotesKo: { type: 'STRING', description: '매장 직원의 안내사항(한국어 요약)' },
                    staffMessageLocal: { type: 'STRING', description: '현장 방문 시 직원에게 보여줄 현지어 확인 문구' },
                  },
                  required: ['outcome', 'staffNotesKo'],
                },
              },
            ],
          },
        ],
      },
    };

    geminiWs.send(JSON.stringify(setupMsg));
  });

  // Gemini -> Twilio 오디오 전달 및 함수 호출 처리
  geminiWs.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw.toString());
      if (msg.serverContent?.interrupted && streamSid) {
        console.log('[BARGE-IN] 상대방 발화 감지 -> Twilio 오디오 버퍼 초기화:', jobId);
        twilioWs.send(JSON.stringify({ event: 'clear', streamSid }));
      }
      if (msg.setupComplete) {
        console.log('[GEMINI] 설정 완료 -> AI 첫 인사 시작:', jobId);
        geminiWs.send(JSON.stringify({
          clientContent: {
            turns: [{ role: 'user', parts: [{ text: '연결됨. 즉시 짧게 인사하고 예약 요청하세요.' }] }],
            turnComplete: true
          }
        }));
      }

      // 1) 오디오 응답 전달
      const parts = msg.serverContent?.modelTurn?.parts || [];
      for (const part of parts) {
        if (part.inlineData?.data && streamSid && twilioWs.readyState === WebSocket.OPEN) {
          const mulawPayload = pcm24kToMulaw8k(part.inlineData.data);
          twilioWs.send(
            JSON.stringify({
              event: 'media',
              streamSid,
              media: { payload: mulawPayload },
            })
          );
        }
      }

      // 2) 예약 완료 함수 호출 처리
      const toolCalls = msg.toolCall?.functionCalls || [];
      if (toolCalls.length > 0) console.log('[GEMINI] toolCall 수신:', JSON.stringify(toolCalls));
      for (const call of toolCalls) {
        if (call.name === 'complete_reservation') {
          const args = call.args || {};
          const cur = jobs.get(jobId);
          if (cur) {
            const isConfirmed = args.outcome === 'CONFIRMED';
            jobs.set(jobId, {
              ...cur,
              status: 'COMPLETED',
              outcome: args.outcome,
              statusMessage: isConfirmed ? '예약이 확정되었습니다!' : '예약 처리가 완료되었습니다.',
              voucher: isConfirmed
                ? {
                    placeName: cur.target.placeName,
                    confirmedDateTime: args.confirmedDateTime || cur.reservation.formattedDateTime,
                    partySize: cur.reservation.partySize,
                    guestNameKo: cur.reservation.guestName,
                    guestNameLocal: cur.reservation.guestName,
                    country: cur.target.country,
                    staffNotesKo: args.staffNotesKo || '예약이 정상 확정되었습니다.',
                    staffMessageLocal:
                      args.staffMessageLocal ||
                      `Reservation confirmed for ${cur.reservation.guestName} (${cur.reservation.partySize} guests).`,
                    confirmationCode: `GAC-${String(Date.now()).slice(-6)}`,
                  }
                : null,
            });
            console.log(`[GEMINI] 예약 결과 기록 완료: ${jobId} -> ${args.outcome}`);
          }

          // Gemini에 함수 실행 완료 응답 전송
          geminiWs.send(
            JSON.stringify({
              toolResponse: {
                functionResponses: [{ id: call.id, name: call.name, response: { ok: true } }],
              },
            })
          );
        }
      }
    } catch (err) {
      console.error('[GEMINI] 메시지 처리 오류:', err.message);
    }
  });

  // Twilio -> Gemini 오디오 전달
  twilioWs.on('message', (raw) => {
    try {
      const data = JSON.parse(raw.toString());
      if (data.event === 'start') {
        streamSid = data.start.streamSid;
        console.log(`[TWILIO] 스트림 시작: ${streamSid}`);
      } else if (data.event === 'media' && geminiWs.readyState === WebSocket.OPEN) {
        const pcm16kBase64 = mulaw8kToPcm16k(data.media.payload);
        geminiWs.send(
          JSON.stringify({
            realtimeInput: {
              audio: { mimeType: 'audio/pcm;rate=16000', data: pcm16kBase64 }
            },
          })
        );
      } else if (data.event === 'stop') {
        console.log(`[TWILIO] 스트림 종료: ${streamSid}`);
        if (geminiWs.readyState === WebSocket.OPEN) geminiWs.close();
      }
    } catch (err) {
      console.error('[TWILIO WS] 오류:', err.message);
    }
  });

  twilioWs.on('close', () => {
    if (geminiWs.readyState === WebSocket.OPEN) geminiWs.close();
  });

  geminiWs.on('error', (err) => console.error('[GEMINI WS] 오류:', err.message));
  geminiWs.on('close', (code, reason) => console.log('[GEMINI] 연결 종료:', jobId, 'code=' + code, 'reason=' + (reason ? reason.toString() : '')));
}

server.listen(PORT, () => {
  console.log(`AI Phone Bridge running on :${PORT} (MOCK_MODE: ${IS_MOCK_MODE}, MODEL: ${GEMINI_LIVE_MODEL})`);
});