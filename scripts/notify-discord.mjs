// data/programs.json에서 마감 임박(D-3 이내, 기본 3일) 공고를 골라 Discord 웹훅으로 알리는 스크립트.
// 외부 패키지 없이 Node.js 내장 기능만 사용한다.
//
// 동작
// - 기준 시각은 Asia/Seoul 날짜. 테스트용으로 NOW_ISO 환경변수를 지원한다.
// - D-0(D-Day) ~ D-N(NOTIFY_DAYS, 기본 3) 공고만 마감 임박순으로 고른다. 이미 지난 공고는 넣지 않는다.
// - DISCORD_WEBHOOK_URL이 없으면 경고만 남기고 exit 0. 웹훅을 호출하지 않는다.
// - 대상이 없으면 "D-3 이내 마감 공고 없음 — Discord 알림 생략"을 출력하고 exit 0.
// - DRY_RUN=true면 실제 전송 없이 payload 요약만 출력하고 exit 0.
// - 실제 전송 실패(비-2xx·네트워크 오류)는 process.exitCode = 1로 실패를 반환한다.
//   워크플로에서는 데이터 갱신을 막지 않도록 continue-on-error: true 스텝으로 부른다.
// - DISCORD_WEBHOOK_URL 값은 로그·에러·요약에 남기지 않는다.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const BOARD_URL = 'https://swissweden.github.io/youth-deadline-board/';
export const DEFAULT_NOTIFY_DAYS = 3;
const MAX_NOTIFY_DAYS = 60;
const TIME_ZONE = 'Asia/Seoul';
const DAY_MS = 24 * 60 * 60 * 1000;
const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];

const WEBHOOK_TIMEOUT_MS = 10000;
const MAX_ATTEMPTS = 3; // 최초 요청 + 최대 2회 재시도
const RETRY_BACKOFF_MS = 1000;
const MAX_RETRY_AFTER_MS = 10000;

const MAX_MESSAGES = 3;
const MAX_EMBEDS_PER_MESSAGE = 10;
const MAX_EMBED_TOTAL_CHARS = 6000;
const MAX_CONTENT_LENGTH = 2000;
const MAX_TITLE_LENGTH = 256;
const MAX_FIELD_VALUE = 1024;

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(SCRIPT_DIR, '..');
const DEFAULT_DATA_FILE = path.join(ROOT, 'data', 'programs.json');

const dateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const timeFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: TIME_ZONE,
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

export function kstDateString(date) {
  return dateFormatter.format(date); // YYYY-MM-DD
}

export function kstTimeString(date) {
  return timeFormatter.format(date); // HH:mm
}

function kstParts(date) {
  return kstDateString(date).split('-').map(Number);
}

export function kstDayNumber(date) {
  const parts = kstParts(date);
  return Math.floor(Date.UTC(parts[0], parts[1] - 1, parts[2]) / DAY_MS);
}

export function kstWeekday(date) {
  const parts = kstParts(date);
  return WEEKDAYS[new Date(Date.UTC(parts[0], parts[1] - 1, parts[2])).getUTCDay()];
}

export function formatKstDateTime(date) {
  return kstDateString(date) + ' (' + kstWeekday(date) + ') ' + kstTimeString(date) + ' KST';
}

export function formatBadge(daysLeft) {
  return daysLeft <= 0 ? 'D-Day' : 'D-' + daysLeft;
}

// 외부 데이터(공고 제목·기관명 등)를 Discord에 넣기 전에 정리한다.
function cleanText(value, maxLength) {
  let text = String(value == null ? '' : value)
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  // 본문에 섞인 멘션 표기를 깨뜨린다. (payload의 allowed_mentions도 비활성화한다.)
  text = text.replace(/@(everyone|here)/gi, '@\u200b$1');
  if (maxLength && text.length > maxLength) {
    text = text.slice(0, Math.max(1, maxLength - 1)).trimEnd() + '…';
  }
  return text;
}

function truncate(text, maxLength) {
  if (text.length <= maxLength) return text;
  return text.slice(0, Math.max(1, maxLength - 1)) + '…';
}

function safeHttpUrl(value) {
  const text = String(value == null ? '' : value).trim();
  if (!/^https?:\/\//i.test(text)) return '';
  try {
    const url = new URL(text);
    return url.protocol === 'https:' || url.protocol === 'http:' ? text : '';
  } catch (error) {
    return '';
  }
}

// 웹훅 URL(토큰 포함)이 로그·에러에 남지 않도록 가린다.
export function redactSecrets(text, webhookUrl) {
  let out = String(text == null ? '' : text);
  if (webhookUrl) {
    out = out.split(webhookUrl).join('[webhook-masked]');
    const token = webhookUrl.split('/').filter(Boolean).pop();
    if (token && token.length >= 8) out = out.split(token).join('[webhook-masked]');
  }
  out = out.replace(/https?:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/webhooks\/\S+/gi, '[webhook-masked]');
  out = out.replace(/\/api\/webhooks\/\d+\/[A-Za-z0-9_-]+/g, '/api/webhooks/[masked]');
  return out;
}

export function resolveNotifyDays(env = {}, warn = () => {}) {
  const raw = env.NOTIFY_DAYS;
  if (raw === undefined || raw === null || String(raw).trim() === '') return DEFAULT_NOTIFY_DAYS;
  const text = String(raw).trim();
  if (/^\d+$/.test(text)) {
    const days = Number(text);
    if (Number.isInteger(days) && days >= 0 && days <= MAX_NOTIFY_DAYS) return days;
  }
  warn('[notify-discord] 경고 — NOTIFY_DAYS 값이 올바르지 않아 기본값 ' + DEFAULT_NOTIFY_DAYS + '을 사용합니다.');
  return DEFAULT_NOTIFY_DAYS;
}

export function resolveNow(env = {}, warn = () => {}) {
  const raw = env.NOW_ISO;
  if (raw === undefined || raw === null || String(raw).trim() === '') return new Date();
  const date = new Date(String(raw).trim());
  if (Number.isNaN(date.getTime())) {
    warn('[notify-discord] 경고 — NOW_ISO 형식이 올바르지 않아 현재 시각을 사용합니다.');
    return new Date();
  }
  return date;
}

// 0 <= daysLeft <= notifyDays 이고 아직 마감 시각이 지나지 않은 공고만 고른다.
// daysLeft는 Asia/Seoul 달력 날짜 차이다. (D-Day는 오늘 마감이면서 아직 남은 공고)
export function selectPrograms(programs, now, notifyDays) {
  const list = Array.isArray(programs) ? programs : [];
  const nowMs = now.getTime();
  const nowDay = kstDayNumber(now);
  const targets = [];

  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    if (typeof item.deadline !== 'string' || item.deadline.trim() === '') continue;
    const deadline = new Date(item.deadline);
    if (Number.isNaN(deadline.getTime())) continue;
    if (deadline.getTime() <= nowMs) continue; // 이미 마감된 공고
    const daysLeft = kstDayNumber(deadline) - nowDay;
    if (daysLeft < 0 || daysLeft > notifyDays) continue;
    targets.push({ program: item, deadline: deadline, daysLeft: daysLeft });
  }

  targets.sort(function (a, b) {
    if (a.deadline.getTime() !== b.deadline.getTime()) return a.deadline.getTime() - b.deadline.getTime();
    return String(a.program.id || '').localeCompare(String(b.program.id || ''));
  });
  return targets;
}

function colorFor(daysLeft) {
  if (daysLeft <= 0) return 0xe5484d; // D-Day
  if (daysLeft === 1) return 0xf76814; // D-1
  if (daysLeft === 2) return 0xf5a524; // D-2
  return 0x3b82f6; // D-3 이상
}

function buildEmbed(target) {
  const program = target.program;
  const badge = formatBadge(target.daysLeft);
  const category = cleanText(program.category, 40) || '기타';
  const title = cleanText(program.title, 200) || '(제목 없음)';
  const org = cleanText(program.org, 200) || '(기관 미상)';

  const embed = {
    title: cleanText(badge + ' · ' + title, MAX_TITLE_LENGTH),
    color: colorFor(target.daysLeft),
    fields: [
      { name: '구분', value: cleanText(category, MAX_FIELD_VALUE), inline: true },
      { name: '기관', value: cleanText(org, MAX_FIELD_VALUE), inline: true },
      { name: '마감', value: formatKstDateTime(target.deadline), inline: true },
    ],
  };
  const url = safeHttpUrl(program.url);
  if (url) embed.url = url;
  return embed;
}

// Discord 제한 계산용 : embed 하나의 글자 수 합.
function measureEmbed(embed) {
  let length = 0;
  if (embed.title) length += embed.title.length;
  if (embed.description) length += embed.description.length;
  if (Array.isArray(embed.fields)) {
    for (const field of embed.fields) {
      length += (field.name ? field.name.length : 0) + (field.value ? field.value.length : 0);
    }
  }
  if (embed.footer && embed.footer.text) length += embed.footer.text.length;
  if (embed.author && embed.author.name) length += embed.author.name.length;
  return length;
}

// Discord 제한(content 2,000자 · 메시지당 embed 10개 · 메시지당 embed 합계 6,000자)을 지켜
// 메시지 payload 배열을 만든다. 공고가 아주 많으면 최대 MAX_MESSAGES개까지만 보내고 나머지는 보드 링크로 안내한다.
export function buildMessages(targets, now, notifyDays) {
  const total = targets.length;
  const shown = targets.slice(0, MAX_MESSAGES * MAX_EMBEDS_PER_MESSAGE);
  const hidden = total - shown.length;

  const header =
    '**마감 임박 공고 ' +
    total +
    '건** · ' +
    kstDateString(now) +
    ' (' +
    kstWeekday(now) +
    ') ' +
    kstTimeString(now) +
    ' KST 기준 (D-' +
    notifyDays +
    ' 이내)';
  const footerLine = '보드에서 전체 보기 : ' + BOARD_URL;

  const embeds = shown.map(buildEmbed);
  const groups = [];
  let current = [];
  let currentChars = 0;

  for (const embed of embeds) {
    const length = measureEmbed(embed);
    if (
      current.length > 0 &&
      (current.length >= MAX_EMBEDS_PER_MESSAGE || currentChars + length > MAX_EMBED_TOTAL_CHARS)
    ) {
      groups.push(current);
      current = [];
      currentChars = 0;
    }
    current.push(embed);
    currentChars += length;
  }
  if (current.length > 0) groups.push(current);

  return groups.map(function (group, index) {
    const lines = [
      header + (groups.length > 1 ? ' · ' + (index + 1) + '/' + groups.length : ''),
    ];
    if (index === groups.length - 1 && hidden > 0) {
      lines.push('그 외 ' + hidden + '건은 보드에서 확인');
    }
    lines.push(footerLine);
    const content = truncate(lines.join('\n'), MAX_CONTENT_LENGTH);
    return {
      content: content,
      embeds: group,
      allowed_mentions: { parse: [] },
    };
  });
}

export function parseRetryAfterMs(value, nowMs = Date.now()) {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  if (text === '') return null;
  if (/^[+-]?\d+(\.\d+)?$/.test(text)) {
    const seconds = Number(text);
    if (!Number.isFinite(seconds) || seconds < 0) return null;
    return Math.min(Math.round(seconds * 1000), MAX_RETRY_AFTER_MS);
  }
  const at = Date.parse(text);
  if (Number.isNaN(at)) return null;
  return Math.min(Math.max(at - nowMs, 0), MAX_RETRY_AFTER_MS);
}

function describeStatus(status) {
  if (status === 400) return '요청 형식 오류 — payload 형식·길이 제한 확인';
  if (status === 401) return '인증 실패 — 웹훅 URL이 유효하지 않거나 폐기됨';
  if (status === 403) return '접근 거부 — 웹훅 권한·채널 상태 확인';
  if (status === 404) return '웹훅을 찾을 수 없음 — URL 오타이거나 삭제된 웹훅';
  if (status === 429) return '요청 한도 초과';
  if (status >= 500) return 'Discord 서버 오류';
  return '요청 실패';
}

function retryBackoffMs(attempt) {
  return RETRY_BACKOFF_MS * attempt;
}

function defaultSleep(ms) {
  return new Promise(function (resolve) {
    setTimeout(resolve, ms);
  });
}

async function readErrorBody(response, webhookUrl) {
  try {
    if (!response || typeof response.text !== 'function') return '';
    const text = await response.text();
    if (!text) return '';
    let message = '';
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed.message === 'string') message = parsed.message;
      if (parsed && parsed.code !== undefined) message = message ? message + ' · code ' + parsed.code : 'code ' + parsed.code;
    } catch (error) {
      message = text;
    }
    return truncate(redactSecrets(message.replace(/\s+/g, ' ').trim(), webhookUrl), 160);
  } catch (error) {
    return '';
  }
}

// Discord 웹훅으로 payload 하나를 보낸다.
// 429/5xx·네트워크 오류·시간 초과만 최대 2회 재시도하고(Retry-After 존중), 400/401/403/404 등은 재시도하지 않는다.
export async function sendPayload(webhookUrl, payload, deps = {}) {
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  const sleep = deps.sleep || defaultSleep;
  const warn = deps.warn || console.warn;

  let lastStatus = 0;
  let lastError = '';

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    let response;
    try {
      response = await fetchImpl(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
      });
    } catch (error) {
      const isTimeout = error && (error.name === 'TimeoutError' || error.name === 'AbortError');
      const detail = redactSecrets(error && error.message ? error.message : String(error), webhookUrl);
      lastStatus = 0;
      lastError = isTimeout
        ? '요청 시간 초과 (' + WEBHOOK_TIMEOUT_MS + 'ms)'
        : '네트워크 오류 (' + detail + ')';
      if (attempt < MAX_ATTEMPTS) {
        const waitMs = retryBackoffMs(attempt);
        warn('[notify-discord] ' + lastError + ' — ' + attempt + '/' + (MAX_ATTEMPTS - 1) + '회 재시도 대기 (' + waitMs + 'ms)');
        await sleep(waitMs);
        continue;
      }
      return { ok: false, status: lastStatus, attempts: attempt, error: lastError + ', 최대 ' + MAX_ATTEMPTS + '회 시도 후 실패' };
    }

    const status = Number(response && response.status);

    if (status >= 200 && status <= 299) {
      return { ok: true, status: status, attempts: attempt };
    }

    const bodyMessage = await readErrorBody(response, webhookUrl);

    if (status === 429 || (status >= 500 && status <= 599)) {
      const retryAfter =
        response && response.headers && typeof response.headers.get === 'function'
          ? response.headers.get('retry-after')
          : null;
      const retryAfterMs = parseRetryAfterMs(retryAfter);
      const waitMs = retryAfterMs !== null ? retryAfterMs : retryBackoffMs(attempt);
      lastStatus = status;
      lastError = 'HTTP ' + status + (bodyMessage ? ' (' + bodyMessage + ')' : '') + ' — 일시 오류';
      if (attempt < MAX_ATTEMPTS) {
        warn('[notify-discord] ' + lastError + ' — ' + attempt + '/' + (MAX_ATTEMPTS - 1) + '회 재시도 대기 (' + waitMs + 'ms)');
        await sleep(waitMs);
        continue;
      }
      return {
        ok: false,
        status: status,
        attempts: attempt,
        error: lastError + ', 최대 ' + MAX_ATTEMPTS + '회 시도 후 실패',
      };
    }

    // 400/401/403/404를 포함한 나머지 상태는 재시도하지 않는다.
    lastStatus = status;
    lastError =
      'HTTP ' +
      status +
      ' — ' +
      describeStatus(status) +
      (bodyMessage ? ' [' + bodyMessage + ']' : '');
    return { ok: false, status: status, attempts: attempt, error: lastError };
  }

  return { ok: false, status: lastStatus, attempts: MAX_ATTEMPTS, error: lastError || '알 수 없는 오류' };
}

export function writeSummary(markdown, env, warn = console.warn) {
  const file = env && env.GITHUB_STEP_SUMMARY;
  if (!file) return;
  try {
    fs.appendFileSync(file, markdown, 'utf8');
  } catch (error) {
    warn('[notify-discord] GITHUB_STEP_SUMMARY 기록을 건너뜁니다 : ' + (error && error.message ? error.message : String(error)));
  }
}

export function buildSummary({ nowLabel, windowLabel, targets, statusLine }) {
  const lines = [];
  lines.push('## Discord 마감 ' + windowLabel + ' 알림');
  lines.push('');
  lines.push('- 기준 시각 : ' + nowLabel);
  lines.push('- 대상 : ' + targets.length + '건 (' + windowLabel + ' 이내)');
  lines.push('- 결과 : ' + statusLine);
  if (targets.length > 0) {
    lines.push('- 마감 임박 공고');
    targets.forEach(function (target) {
      lines.push(
        '  - ' +
          formatBadge(target.daysLeft) +
          ' · [' +
          cleanText(target.program.category, 40) +
          '] ' +
          cleanText(target.program.title, 200) +
          ' — ' +
          cleanText(target.program.org, 100) +
          ' · ' +
          formatKstDateTime(target.deadline)
      );
    });
  }
  return lines.join('\n') + '\n';
}

function printDryRun(log, nowLabel, windowLabel, targets, messages) {
  log('== Discord ' + windowLabel + ' 알림 payload (DRY_RUN) ==');
  log('기준 시각 : ' + nowLabel + ' · 대상 ' + targets.length + '건 · 메시지 ' + messages.length + '건');

  let index = 0;
  messages.forEach(function (payload, messageIndex) {
    log('--- 메시지 ' + (messageIndex + 1) + '/' + messages.length + ' · embeds ' + payload.embeds.length + '개 · content ' + payload.content.length + '자 ---');
    log('content : ' + payload.content.replace(/\n/g, ' | '));
    payload.embeds.forEach(function (embed) {
      index += 1;
      const fields = {};
      (embed.fields || []).forEach(function (field) {
        fields[field.name] = field.value;
      });
      log('[' + index + '] ' + embed.title);
      log('    구분 : ' + (fields['구분'] || '') + ' · 기관 : ' + (fields['기관'] || '') + ' · 마감 : ' + (fields['마감'] || ''));
      log('    링크 : ' + (embed.url || '(없음)'));
    });
  });
  log('DRY_RUN=true — 실제 웹훅은 호출하지 않았습니다.');
}

// 스크립트 본체. 종료 코드(0 또는 1)를 반환한다.
export async function run(options = {}) {
  const env = options.env || process.env;
  const log = options.log || console.log;
  const warn = options.warn || console.warn;
  const error = options.error || console.error;
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const sleep = options.sleep || defaultSleep;

  const dataFile = env.DATA_FILE ? path.resolve(String(env.DATA_FILE)) : DEFAULT_DATA_FILE;
  let programs;
  try {
    programs = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
  } catch (err) {
    error('[notify-discord] 실패 — data/programs.json을 읽지 못했습니다 : ' + (err && err.message ? err.message : String(err)));
    writeSummary('- 결과 : 실패 — data/programs.json을 읽지 못했습니다.\n', env, warn);
    return 1;
  }
  if (!Array.isArray(programs)) {
    error('[notify-discord] 실패 — data/programs.json 형식이 배열이 아닙니다.');
    writeSummary('- 결과 : 실패 — data/programs.json 형식이 배열이 아닙니다.\n', env, warn);
    return 1;
  }

  const notifyDays = resolveNotifyDays(env, warn);
  const now = resolveNow(env, warn);
  const windowLabel = 'D-' + notifyDays;
  const nowLabel = kstDateString(now) + ' (' + kstWeekday(now) + ') ' + kstTimeString(now) + ' KST';
  const targets = selectPrograms(programs, now, notifyDays);
  const webhookUrl = String(env.DISCORD_WEBHOOK_URL || '').trim();
  const dryRun = String(env.DRY_RUN || '').trim().toLowerCase() === 'true';

  log('[notify-discord] 기준 시각 : ' + nowLabel + ' · ' + windowLabel + ' 이내 · 대상 ' + targets.length + '건');

  if (targets.length === 0) {
    log(windowLabel + ' 이내 마감 공고 없음 — Discord 알림 생략');
    writeSummary(
      buildSummary({
        nowLabel: nowLabel,
        windowLabel: windowLabel,
        targets: targets,
        statusLine: '생략 — ' + windowLabel + ' 이내 마감 공고 없음',
      }),
      env,
      warn
    );
    return 0;
  }

  const messages = buildMessages(targets, now, notifyDays);
  const embedCount = messages.reduce(function (sum, payload) {
    return sum + payload.embeds.length;
  }, 0);

  if (dryRun) {
    printDryRun(log, nowLabel, windowLabel, targets, messages);
    writeSummary(
      buildSummary({
        nowLabel: nowLabel,
        windowLabel: windowLabel,
        targets: targets,
        statusLine: 'DRY_RUN — 실제 전송 없음 (메시지 ' + messages.length + '건 · embeds ' + embedCount + '개)',
      }),
      env,
      warn
    );
    return 0;
  }

  if (!webhookUrl) {
    warn('[notify-discord] 경고 — DISCORD_WEBHOOK_URL이 없어 Discord 알림을 건너뜁니다. (대상 ' + targets.length + '건)');
    writeSummary(
      buildSummary({
        nowLabel: nowLabel,
        windowLabel: windowLabel,
        targets: targets,
        statusLine: '생략 — DISCORD_WEBHOOK_URL 없음',
      }),
      env,
      warn
    );
    return 0;
  }

  if (!/^https:\/\//i.test(webhookUrl)) {
    error('[notify-discord] 실패 — DISCORD_WEBHOOK_URL이 https 주소가 아니라 전송하지 않았습니다.');
    writeSummary(
      buildSummary({
        nowLabel: nowLabel,
        windowLabel: windowLabel,
        targets: targets,
        statusLine: '실패 — DISCORD_WEBHOOK_URL 형식 오류',
      }),
      env,
      warn
    );
    return 1;
  }

  let sent = 0;
  let lastStatus = 0;

  for (let i = 0; i < messages.length; i += 1) {
    const result = await sendPayload(webhookUrl, messages[i], {
      fetchImpl: fetchImpl,
      sleep: sleep,
      log: log,
      warn: warn,
    });
    if (!result.ok) {
      error(
        '[notify-discord] 실패 — Discord 알림 전송 실패 (' +
          (i + 1) +
          '/' +
          messages.length +
          '번째 메시지) : ' +
          result.error +
          ' · 시도 ' +
          result.attempts +
          '회'
      );
      writeSummary(
        buildSummary({
          nowLabel: nowLabel,
          windowLabel: windowLabel,
          targets: targets,
          statusLine:
            '실패 — ' +
            result.error +
            ' · 시도 ' +
            result.attempts +
            '회' +
            (sent > 0 ? ' · 메시지 ' + sent + '/' + messages.length + '건만 전송됨' : ''),
        }),
        env,
        warn
      );
      return 1;
    }
    sent += 1;
    lastStatus = result.status;
  }

  log('[notify-discord] 전송 완료 — 대상 ' + targets.length + '건 · 메시지 ' + messages.length + '건 · HTTP ' + lastStatus);
  writeSummary(
    buildSummary({
      nowLabel: nowLabel,
      windowLabel: windowLabel,
      targets: targets,
      statusLine: '성공 — 메시지 ' + messages.length + '건 전송 · HTTP ' + lastStatus,
    }),
    env,
    warn
  );
  return 0;
}

const invokedPath = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : '';
if (import.meta.url === invokedPath) {
  run({ env: process.env })
    .then(function (code) {
      process.exitCode = code;
    })
    .catch(function (err) {
      const detail = err && err.stack ? err.stack : String(err);
      console.error('[notify-discord] 예상하지 못한 오류 : ' + redactSecrets(detail, String(process.env.DISCORD_WEBHOOK_URL || '').trim()));
      process.exitCode = 1;
    });
}
